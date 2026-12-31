import type { MotivoFalha } from '@dragometro/armazenamento';
import { consultarNota, ErroHttpSefaz, ErroSemItens, exigeNavegador, lerChave, type NotaFiscal } from '@dragometro/sefaz';
import { Platform } from 'react-native';
import { urlDaApi } from './api';

/** Falha numa consulta à SEFAZ, com o motivo que decide quanto a fila espera. */
export class ErroConsulta extends Error {
  constructor(
    mensagem: string,
    readonly motivo: MotivoFalha,
  ) {
    super(mensagem);
    this.name = 'ErroConsulta';
  }
}

/** Esta consulta deve abrir direto no WebView (`PaginaSefazOculta`), sem consulta direta antes? */
export function abrirNoNavegador(chave: string): boolean {
  return Platform.OS !== 'web' && exigeNavegador(lerChave(chave).uf);
}

export type ResultadoBusca =
  | { tipo: 'nota'; nota: NotaFiscal }
  /** O portal pediu JavaScript: abra a página no WebView (`PaginaSefazOculta`). */
  | { tipo: 'usar-navegador' };

/**
 * Busca a nota a partir do conteúdo do QR Code, com uma consulta direta.
 * - No celular: vai direto à SEFAZ; o cupom não passa pelo nosso servidor. Se vier uma
 *   página sem itens, o estado provavelmente exige navegador, e a fila abre o WebView.
 *   Se o portal recusou (403, 429...), não insiste.
 * - Na Web: o navegador bloqueia a SEFAZ (CORS), então a consulta passa pela API.
 */
export async function buscarNota(conteudoQr: string): Promise<ResultadoBusca> {
  if (Platform.OS !== 'web') {
    try {
      return { tipo: 'nota', nota: await consultarNota(conteudoQr, fetchComLimite(20_000)) };
    } catch (e) {
      if (e instanceof ErroSemItens) return { tipo: 'usar-navegador' };
      if (e instanceof ErroHttpSefaz) throw new ErroConsulta(e.message, 'portal');
      if (e instanceof Error && e.name === 'AbortError') {
        throw new ErroConsulta('A SEFAZ demorou demais para responder.', 'portal');
      }
      throw new ErroConsulta('Não foi possível chegar à SEFAZ. Confira a internet.', 'rede');
    }
  }

  const api = urlDaApi();
  if (!api) {
    throw new ErroConsulta('Na versão Web é preciso configurar EXPO_PUBLIC_API_URL para consultar a SEFAZ.', 'rede');
  }
  let resposta: Response;
  try {
    resposta = await fetch(`${api}/nfce?url=${encodeURIComponent(conteudoQr)}`);
  } catch {
    throw new ErroConsulta('A API não respondeu. Confira se ela está rodando (pnpm api).', 'rede');
  }
  if (!resposta.ok) {
    const corpo = (await resposta.json().catch(() => null)) as { erro?: string; motivo?: MotivoFalha } | null;
    throw new ErroConsulta(corpo?.erro ?? `A API respondeu ${resposta.status}`, corpo?.motivo ?? 'rede');
  }
  return { tipo: 'nota', nota: (await resposta.json()) as NotaFiscal };
}

/** `fetch` que desiste depois de `ms` milissegundos (o portal pode segurar a conexão). */
function fetchComLimite(ms: number): typeof fetch {
  return (async (url: RequestInfo | URL, init?: RequestInit) => {
    const controle = new AbortController();
    const timer = setTimeout(() => controle.abort(), ms);
    try {
      return await fetch(url, { ...init, signal: controle.signal });
    } finally {
      clearTimeout(timer);
    }
  }) as typeof fetch;
}
