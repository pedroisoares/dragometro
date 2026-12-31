import cors from '@fastify/cors';
import { subitens, variacaoMensal, variacaoMensalCategoria, type Indice } from '@dragometro/ibge';
import { chaveDoQrCode, consultarNota, ErroHttpSefaz, ErroSemItens } from '@dragometro/sefaz';
import Fastify, { type FastifyInstance } from 'fastify';
import { encerrarOcr, reconhecerTexto } from './ocr';

export interface OpcoesApp {
  /** Permite trocar o fetch nos testes. */
  fetchFn?: typeof fetch;
  logger?: boolean;
}

const INDICES: readonly Indice[] = ['IPCA', 'INPC'];

/**
 * API do Dragômetro. Por enquanto ela:
 *  - faz a ponte com a SEFAZ para a versão Web (o navegador bloqueia a chamada direta);
 *  - repassa os índices do IBGE.
 * Próximos passos: contas, sincronização e banco PostgreSQL.
 */
export async function criarApp({ fetchFn = fetch, logger = false }: OpcoesApp = {}): Promise<FastifyInstance> {
  const app = Fastify({ logger });
  await app.register(cors, { origin: true });

  app.get('/health', async () => ({ ok: true }));
  app.addHook('onClose', encerrarOcr);

  // OCR da foto do cupom. Recebe a imagem em base64 (JPEG ou PNG) e devolve o texto.
  // A imagem não é guardada.
  app.post<{ Body: { imagemBase64?: string } }>(
    '/ocr',
    { bodyLimit: 15 * 1024 * 1024 },
    async (req, reply) => {
      const base64 = req.body?.imagemBase64?.replace(/^data:image\/\w+;base64,/, '');
      if (!base64) return reply.code(400).send({ erro: 'Envie a imagem em imagemBase64' });
      const imagem = Buffer.from(base64, 'base64');
      if (imagem.length < 100) return reply.code(400).send({ erro: 'Imagem inválida' });
      try {
        return { texto: await reconhecerTexto(imagem) };
      } catch (e) {
        req.log.warn(e);
        return reply.code(422).send({ erro: 'Não foi possível ler a imagem' });
      }
    },
  );

  app.get<{ Querystring: { url?: string } }>('/nfce', async (req, reply) => {
    const url = req.query.url;
    if (!url) return reply.code(400).send({ erro: 'Informe ?url= com o conteúdo do QR Code' });

    let destino: URL;
    try {
      chaveDoQrCode(url); // garante que é mesmo um QR de NFC-e
      destino = new URL(url);
    } catch {
      return reply.code(400).send({ erro: 'QR Code de NFC-e inválido' });
    }
    // Só consultamos portais de governo, para a API não virar um proxy aberto.
    if (destino.protocol !== 'https:' && destino.protocol !== 'http:') {
      return reply.code(400).send({ erro: 'Endereço inválido' });
    }
    if (!destino.hostname.endsWith('.gov.br')) {
      return reply.code(400).send({ erro: 'O QR Code não aponta para um portal .gov.br' });
    }

    try {
      return await consultarNota(destino.toString(), fetchFn);
    } catch (e) {
      req.log.warn(e);
      // `portal`: a SEFAZ respondeu, mas sem a nota (limite, verificação, erro). `rede`: nem chegou lá.
      const motivo = e instanceof ErroSemItens || e instanceof ErroHttpSefaz ? 'portal' : 'rede';
      return reply.code(502).send({ erro: e instanceof Error ? e.message : 'Falha ao consultar a SEFAZ', motivo });
    }
  });

  app.get<{ Params: { indice: string }; Querystring: { ultimos?: string } }>(
    '/indices/:indice',
    async (req, reply) => {
      const indice = req.params.indice.toUpperCase() as Indice;
      if (!INDICES.includes(indice)) return reply.code(404).send({ erro: 'Use IPCA ou INPC' });
      const ultimos = Math.min(Math.max(Number(req.query.ultimos ?? 12) || 12, 1), 120);
      try {
        const serie = await variacaoMensal(indice, { ultimos }, fetchFn);
        return { indice, serie: Object.fromEntries(serie) };
      } catch (e) {
        req.log.warn(e);
        return reply.code(502).send({ erro: 'Falha ao consultar o IBGE' });
      }
    },
  );

  app.get<{ Params: { indice: string; sidra: string }; Querystring: { ultimos?: string } }>(
    '/indices/:indice/categoria/:sidra',
    async (req, reply) => {
      const indice = req.params.indice.toUpperCase() as Indice;
      if (!INDICES.includes(indice)) return reply.code(404).send({ erro: 'Use IPCA ou INPC' });
      if (!/^\d{1,7}$/.test(req.params.sidra)) return reply.code(400).send({ erro: 'Código SIDRA inválido' });
      const ultimos = Math.min(Math.max(Number(req.query.ultimos ?? 12) || 12, 1), 120);
      try {
        const serie = await variacaoMensalCategoria(indice, req.params.sidra, { ultimos }, fetchFn);
        return { indice, sidra: req.params.sidra, serie: Object.fromEntries(serie) };
      } catch (e) {
        req.log.warn(e);
        return reply.code(502).send({ erro: 'Falha ao consultar o IBGE' });
      }
    },
  );

  app.get<{ Params: { indice: string } }>('/indices/:indice/subitens', async (req, reply) => {
    const indice = req.params.indice.toUpperCase() as Indice;
    if (!INDICES.includes(indice)) return reply.code(404).send({ erro: 'Use IPCA ou INPC' });
    try {
      return { indice, subitens: await subitens(indice, { ultimos: 1 }, fetchFn) };
    } catch (e) {
      req.log.warn(e);
      return reply.code(502).send({ erro: 'Falha ao consultar o IBGE' });
    }
  });

  return app;
}
