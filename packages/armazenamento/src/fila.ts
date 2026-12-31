import type { BancoSQL } from './banco';
import { emTransacao } from './transacao';

/**
 * Fila de cupons lidos (QR Code) que ainda não foram consultados na SEFAZ.
 *
 * Na prática, o portal de SP para de responder depois de poucas consultas seguidas (não
 * achamos limite publicado para a página do QR Code). Então o app
 * consulta um cupom por vez, com intervalo, e, quando o portal para de responder, espera
 * cada vez mais antes de tentar de novo. A espera fica guardada no banco: fechar e abrir
 * o app não recomeça as tentativas.
 */

/** Intervalo entre duas consultas que deram certo. */
export const INTERVALO_MS = 60_000;
/** Pausa da fila depois de 1, 2, 3... falhas seguidas do portal (a última se repete). */
export const PAUSAS_MS = [30, 60, 120, 240].map((min) => min * 60_000);
/** Espera quando o problema é a conexão do aparelho, e não o portal. */
export const PAUSA_REDE_MS = 2 * 60_000;
/** Depois disso o cupom só é consultado se a pessoa pedir (pode nem existir no portal). */
export const MAX_TENTATIVAS = 6;

/** `portal`: respondeu sem os itens, recusou ou demorou demais. `rede`: não deu para chegar nele. */
export type MotivoFalha = 'portal' | 'rede';

export interface Pendente {
  chave: string;
  /** Conteúdo do QR Code. Fica só no aparelho e é apagado quando a nota é salva. */
  url: string;
  lidoEm: string;
  tentativas: number;
  ultimoErro: string | null;
}

export interface EstadoFila {
  /** Falhas seguidas do portal. Zera quando uma consulta dá certo. */
  falhasSeguidas: number;
  /** Quando a próxima consulta automática pode ser feita (ms desde 1970; 0 = já). */
  proximaEm: number;
}

/** A nota com esta chave já está salva? Confira antes de consultar a SEFAZ. */
export async function notaSalva(db: BancoSQL, chave: string): Promise<boolean> {
  return (await db.getFirstAsync('SELECT 1 AS sim FROM notas WHERE chave = ?', [chave])) !== null;
}

export type ResultadoEnfileirar = 'nova' | 'ja-na-fila' | 'ja-salva';

/** Guarda um cupom para consultar. Não entra se já estiver salvo ou na fila. */
export async function enfileirar(
  db: BancoSQL,
  chave: string,
  url: string,
  lidoEm: string = new Date().toISOString(),
): Promise<ResultadoEnfileirar> {
  if (await notaSalva(db, chave)) return 'ja-salva';
  const { changes } = await db.runAsync('INSERT OR IGNORE INTO pendentes (chave, url, lido_em) VALUES (?, ?, ?)', [
    chave,
    url,
    lidoEm,
  ]);
  return changes > 0 ? 'nova' : 'ja-na-fila';
}

/** Cupons na fila, na ordem em que serão consultados: menos tentativas primeiro, depois os mais antigos. */
export async function listarPendentes(db: BancoSQL): Promise<Pendente[]> {
  return db.getAllAsync<Pendente>(
    `SELECT chave, url, lido_em AS lidoEm, tentativas, ultimo_erro AS ultimoErro
       FROM pendentes ORDER BY tentativas, lido_em, chave`,
    [],
  );
}

/** O próximo da fila para a consulta automática. */
export function proximoDaFila(pendentes: Pendente[]): Pendente | undefined {
  return pendentes.find((p) => p.tentativas < MAX_TENTATIVAS);
}

export async function removerPendente(db: BancoSQL, chave: string): Promise<void> {
  await db.runAsync('DELETE FROM pendentes WHERE chave = ?', [chave]);
}

export async function estadoDaFila(db: BancoSQL, agora: number = Date.now()): Promise<EstadoFila> {
  const e = await db.getFirstAsync<EstadoFila>(
    'SELECT falhas_seguidas AS falhasSeguidas, proxima_em AS proximaEm FROM fila_sefaz WHERE id = 1',
    [],
  );
  if (!e) return { falhasSeguidas: 0, proximaEm: 0 };
  // Se o relógio do aparelho voltou no tempo, a espera nunca passa da maior pausa.
  return { ...e, proximaEm: Math.min(e.proximaEm, agora + PAUSAS_MS.at(-1)!) };
}

async function gravarEstado(db: BancoSQL, e: EstadoFila): Promise<void> {
  await db.runAsync(
    `INSERT INTO fila_sefaz (id, falhas_seguidas, proxima_em) VALUES (1, ?, ?)
     ON CONFLICT(id) DO UPDATE SET falhas_seguidas = excluded.falhas_seguidas, proxima_em = excluded.proxima_em`,
    [e.falhasSeguidas, e.proximaEm],
  );
}

/** A consulta deu certo. (O cupom sai da fila em `salvarNota`, junto com a gravação.) */
export async function registrarSucesso(db: BancoSQL, agora: number = Date.now()): Promise<void> {
  await gravarEstado(db, { falhasSeguidas: 0, proximaEm: agora + INTERVALO_MS });
}

/** A consulta foi interrompida (app em segundo plano): não conta como falha, só respeita o intervalo. */
export async function registrarInterrupcao(db: BancoSQL, agora: number = Date.now()): Promise<void> {
  const { falhasSeguidas, proximaEm } = await estadoDaFila(db, agora);
  await gravarEstado(db, { falhasSeguidas, proximaEm: Math.max(proximaEm, agora + INTERVALO_MS) });
}

/** A consulta falhou: anota no cupom e pausa a fila inteira (o limite é do aparelho, não do cupom). */
export async function registrarFalha(
  db: BancoSQL,
  chave: string,
  motivo: MotivoFalha,
  mensagem: string,
  agora: number = Date.now(),
): Promise<void> {
  const { falhasSeguidas } = await estadoDaFila(db, agora);
  const falhas = motivo === 'portal' ? falhasSeguidas + 1 : falhasSeguidas;
  const pausa = motivo === 'portal' ? PAUSAS_MS[Math.min(falhas, PAUSAS_MS.length) - 1]! : PAUSA_REDE_MS;
  await emTransacao(db, async () => {
    // Falta de internet não gasta tentativa do cupom.
    await db.runAsync('UPDATE pendentes SET tentativas = tentativas + ?, ultimo_erro = ? WHERE chave = ?', [
      motivo === 'portal' ? 1 : 0,
      mensagem,
      chave,
    ]);
    await gravarEstado(db, { falhasSeguidas: falhas, proximaEm: agora + pausa });
  });
}
