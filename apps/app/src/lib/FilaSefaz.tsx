import {
  enfileirar,
  estadoDaFila,
  listarPendentes,
  proximoDaFila,
  registrarFalha,
  registrarInterrupcao,
  registrarSucesso,
  removerPendente,
  salvarNota,
  type EstadoFila,
  type Pendente,
  type ResultadoEnfileirar,
} from '@dragometro/armazenamento';
import { chaveDoQrCode, lerNotaDaPagina, type NotaFiscal } from '@dragometro/sefaz';
import { useSQLiteContext } from 'expo-sqlite';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AppState, Platform } from 'react-native';
import { abrirNoNavegador, buscarNota, ErroConsulta } from './consulta';
import { PaginaSefazOculta } from './PaginaSefazOculta';

export interface CupomSalvo {
  chave: string;
  loja: string;
  itens: number;
}

interface Fila {
  pendentes: Pendente[];
  estado: EstadoFila;
  /** Chave do cupom que está sendo consultado agora. */
  consultando?: string;
  /** Cupons que a fila salvou desde que o app abriu, do mais recente para o mais antigo. */
  salvos: CupomSalvo[];
  /** Problema no banco do aparelho: a fila para até o app ser reaberto. */
  erro?: string;
  adicionar: (conteudoQr: string) => Promise<{ chave: string; resultado: ResultadoEnfileirar }>;
  /** Consulta este cupom já, mesmo com a fila em pausa. */
  tentarAgora: (p: Pendente) => void;
  remover: (chave: string) => Promise<void>;
  /** Relê a fila do banco (depois de salvar uma nota por outro caminho). */
  recarregar: () => Promise<void>;
}

const Contexto = createContext<Fila | null>(null);

export function useFila(): Fila {
  const fila = useContext(Contexto);
  if (!fila) throw new Error('useFila precisa estar dentro de ProvedorFila');
  return fila;
}

type Consulta = { id: number; pendente: Pendente; navegador: boolean };

/**
 * Consulta na SEFAZ, um por vez, os cupons guardados na fila. Fica acima das telas: a pessoa
 * lê vários QR Codes e usa o app enquanto as consultas acontecem. As regras de espera estão
 * em `@dragometro/armazenamento` (fila.ts). Só funciona com o app aberto.
 */
export function ProvedorFila({ children }: { children: ReactNode }) {
  const db = useSQLiteContext();
  const [pendentes, setPendentes] = useState<Pendente[]>([]);
  const [estado, setEstado] = useState<EstadoFila>({ falhasSeguidas: 0, proximaEm: 0 });
  const [pronta, setPronta] = useState(false);
  const [consulta, setConsulta] = useState<Consulta | null>(null);
  const [salvos, setSalvos] = useState<CupomSalvo[]>([]);
  const [erro, setErro] = useState<string>();
  const [aberto, setAberto] = useState(true);
  // Número da consulta em andamento; 0 = nenhuma. Respostas de consultas antigas são ignoradas.
  const ativa = useRef(0);
  const contador = useRef(0);

  const recarregar = useCallback(async () => {
    const [p, e] = await Promise.all([listarPendentes(db), estadoDaFila(db)]);
    setPendentes(p);
    setEstado(e);
  }, [db]);

  /** Fecha a consulta `id` (uma vez só), gravando o resultado antes de liberar a próxima. */
  const encerrar = useCallback(
    async (id: number, gravar: () => Promise<void>) => {
      if (ativa.current !== id) return;
      ativa.current = -1; // encerrando: nem outra consulta começa, nem esta termina duas vezes
      try {
        await gravar();
        await recarregar();
      } catch (e) {
        // Sem conseguir gravar a espera, continuar significaria repetir consultas sem parar.
        setErro(e instanceof Error ? e.message : String(e));
      } finally {
        ativa.current = 0;
        setConsulta(null);
      }
    },
    [recarregar],
  );

  const deuCerto = useCallback(
    (id: number, nota: NotaFiscal) =>
      encerrar(id, async () => {
        await salvarNota(db, nota);
        await registrarSucesso(db);
        setSalvos((s) => [
          { chave: nota.chave, loja: nota.emitente.nome ?? nota.emitente.cnpj, itens: nota.itens.length },
          ...s,
        ]);
      }),
    [db, encerrar],
  );

  const falhou = useCallback(
    (id: number, chave: string, e: unknown) =>
      encerrar(id, () =>
        registrarFalha(
          db,
          chave,
          e instanceof ErroConsulta ? e.motivo : 'portal',
          e instanceof Error ? e.message : String(e),
        ),
      ),
    [db, encerrar],
  );

  const iniciar = useCallback(
    (pendente: Pendente) => {
      if (ativa.current !== 0) return;
      const id = ++contador.current;
      ativa.current = id;
      const navegador = abrirNoNavegador(pendente.chave);
      setConsulta({ id, pendente, navegador });
      if (navegador) return; // o WebView abaixo responde
      buscarNota(pendente.url).then(
        (r) => {
          if (r.tipo === 'nota') void deuCerto(id, r.nota);
          else if (ativa.current === id) setConsulta({ id, pendente, navegador: true });
        },
        (e: unknown) => falhou(id, pendente.chave, e),
      );
    },
    [deuCerto, falhou],
  );

  useEffect(() => {
    recarregar().then(
      () => setPronta(true),
      (e: unknown) => setErro(e instanceof Error ? e.message : String(e)),
    );
  }, [recarregar]);

  // No celular, o sistema congela o app em segundo plano: interrompe sem contar como falha.
  useEffect(() => {
    if (Platform.OS === 'web') return;
    const assinatura = AppState.addEventListener('change', (s) => {
      if (s === 'active') setAberto(true);
      if (s === 'background') {
        setAberto(false);
        if (ativa.current > 0) void encerrar(ativa.current, () => registrarInterrupcao(db));
      }
    });
    return () => assinatura.remove();
  }, [db, encerrar]);

  // Agenda a próxima consulta automática.
  useEffect(() => {
    if (!pronta || !aberto || consulta || erro) return;
    const proximo = proximoDaFila(pendentes);
    if (!proximo) return;
    const t = setTimeout(() => iniciar(proximo), Math.max(0, estado.proximaEm - Date.now()));
    return () => clearTimeout(t);
  }, [pronta, aberto, consulta, erro, pendentes, estado, iniciar]);

  const fila = useMemo<Fila>(
    () => ({
      pendentes,
      estado,
      ...(consulta ? { consultando: consulta.pendente.chave } : {}),
      salvos,
      ...(erro ? { erro } : {}),
      recarregar,
      tentarAgora: iniciar,
      async adicionar(conteudoQr) {
        const { chave } = chaveDoQrCode(conteudoQr);
        // A fila abre este endereço sozinha: só pode ser um portal de governo.
        if (!/^https?:\/\/[a-z0-9.-]+\.gov\.br(:\d+)?([/?#]|$)/i.test(conteudoQr)) {
          throw new Error('Este QR Code não aponta para o portal da SEFAZ (.gov.br).');
        }
        const resultado = await enfileirar(db, chave, conteudoQr);
        await recarregar();
        return { chave, resultado };
      },
      async remover(chave) {
        if (consulta?.pendente.chave === chave) await encerrar(consulta.id, () => registrarInterrupcao(db));
        await removerPendente(db, chave);
        await recarregar();
      },
    }),
    [pendentes, estado, consulta, salvos, erro, recarregar, iniciar, db, encerrar],
  );

  return (
    <Contexto.Provider value={fila}>
      {children}
      {consulta?.navegador && (
        <PaginaSefazOculta
          key={consulta.id}
          url={consulta.pendente.url}
          aoReceberHtml={(html) => {
            let nota: NotaFiscal;
            try {
              nota = lerNotaDaPagina(html, consulta.pendente.url);
            } catch (e) {
              void falhou(consulta.id, consulta.pendente.chave, e);
              return;
            }
            void deuCerto(consulta.id, nota);
          }}
          aoFalhar={(e) => falhou(consulta.id, consulta.pendente.chave, e)}
        />
      )}
    </Contexto.Provider>
  );
}

/** Uma linha sobre a situação da fila, para as telas. */
export function situacaoDaFila({ pendentes, estado, consultando, erro }: Fila): string {
  if (erro) return `A fila parou por um erro no banco do aparelho: ${erro}. Feche e abra o app.`;
  if (consultando) return 'Consultando a SEFAZ...';
  if (pendentes.length === 0) return 'Nenhum cupom esperando.';
  if (!proximoDaFila(pendentes)) return 'As consultas automáticas pararam depois de várias tentativas. Toque em "Tentar agora".';
  const hora = new Date(estado.proximaEm);
  const as = `${String(hora.getHours()).padStart(2, '0')}:${String(hora.getMinutes()).padStart(2, '0')}`;
  if (estado.falhasSeguidas > 0) {
    return `Em pausa: a SEFAZ não entregou o último cupom, talvez por limite de consultas. Próxima tentativa às ${as}.`;
  }
  return estado.proximaEm > Date.now() ? `Próxima consulta às ${as}.` : 'Consultando em instantes.';
}
