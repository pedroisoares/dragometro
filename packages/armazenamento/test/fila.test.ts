import { readFileSync } from 'node:fs';
import { lerNotaDaPagina } from '@dragometro/sefaz';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  enfileirar,
  estadoDaFila,
  INTERVALO_MS,
  listarPendentes,
  MAX_TENTATIVAS,
  migrar,
  notaSalva,
  PAUSA_REDE_MS,
  PAUSAS_MS,
  proximoDaFila,
  registrarFalha,
  registrarInterrupcao,
  registrarSucesso,
  removerPendente,
  salvarCupomFoto,
  salvarNota,
  listarNotas,
  type BancoSQL,
} from '../src';
import { bancoEmMemoria } from './banco-node';

const CHAVE = '35261150234608000159651040000283221000000004';
const nota = lerNotaDaPagina(
  readFileSync(new URL('../../sefaz/test/fixtures/sp-2.html', import.meta.url), 'utf8'),
  CHAVE,
);
const AGORA = Date.parse('2026-12-31T12:00:00Z');

let db: BancoSQL;
beforeEach(async () => {
  db = bancoEmMemoria();
  await migrar(db);
});

describe('fila da SEFAZ', () => {
  it('guarda cada cupom uma vez, na ordem de leitura', async () => {
    expect(await enfileirar(db, 'B', 'url-b', '2026-12-31T10:01:00Z')).toBe('nova');
    expect(await enfileirar(db, 'A', 'url-a', '2026-12-31T10:00:00Z')).toBe('nova');
    expect(await enfileirar(db, 'A', 'url-a')).toBe('ja-na-fila');
    expect((await listarPendentes(db)).map((p) => p.chave)).toEqual(['A', 'B']);
    await removerPendente(db, 'A');
    expect((await listarPendentes(db)).map((p) => p.chave)).toEqual(['B']);
  });

  it('salvar a nota tira o cupom da fila, e ele não entra de novo', async () => {
    await enfileirar(db, CHAVE, 'url');
    expect(await notaSalva(db, CHAVE)).toBe(false);
    await salvarNota(db, nota);
    expect(await listarPendentes(db)).toEqual([]);
    expect(await notaSalva(db, CHAVE)).toBe(true);
    expect(await enfileirar(db, CHAVE, 'url')).toBe('ja-salva');
  });

  it('espera cada vez mais quando o portal falha, e volta ao normal quando funciona', async () => {
    await enfileirar(db, 'A', 'url');
    for (const pausa of [...PAUSAS_MS, PAUSAS_MS.at(-1)!]) {
      await registrarFalha(db, 'A', 'portal', 'demorou', AGORA);
      expect((await estadoDaFila(db, AGORA)).proximaEm).toBe(AGORA + pausa);
    }
    await registrarSucesso(db, AGORA);
    expect(await estadoDaFila(db, AGORA)).toEqual({ falhasSeguidas: 0, proximaEm: AGORA + INTERVALO_MS });
  });

  it('um cupom que falha vai para o fim e, depois do limite, só é consultado a pedido', async () => {
    await enfileirar(db, 'A', 'url', '2026-12-31T10:00:00Z');
    await enfileirar(db, 'B', 'url', '2026-12-31T10:01:00Z');
    await registrarFalha(db, 'A', 'portal', 'demorou', AGORA);
    expect(proximoDaFila(await listarPendentes(db))?.chave).toBe('B');
    await removerPendente(db, 'B');
    for (let i = 1; i < MAX_TENTATIVAS; i++) await registrarFalha(db, 'A', 'portal', 'demorou', AGORA);
    expect(proximoDaFila(await listarPendentes(db))).toBeUndefined();
  });

  it('falta de internet não gasta tentativa nem aumenta a pausa', async () => {
    await enfileirar(db, 'A', 'url');
    await registrarFalha(db, 'A', 'rede', 'sem conexão', AGORA);
    expect((await listarPendentes(db))[0]).toMatchObject({ tentativas: 0, ultimoErro: 'sem conexão' });
    expect(await estadoDaFila(db, AGORA)).toEqual({ falhasSeguidas: 0, proximaEm: AGORA + PAUSA_REDE_MS });
  });

  it('interrupção não encurta uma pausa em andamento', async () => {
    await enfileirar(db, 'A', 'url');
    await registrarFalha(db, 'A', 'portal', 'demorou', AGORA);
    await registrarInterrupcao(db, AGORA + 1000);
    expect((await estadoDaFila(db, AGORA)).proximaEm).toBe(AGORA + PAUSAS_MS[0]!);
  });

  it('relógio do aparelho atrasado não prende a fila', async () => {
    await registrarSucesso(db, AGORA);
    const ontem = AGORA - 24 * 3600_000;
    expect((await estadoDaFila(db, ontem)).proximaEm).toBe(ontem + PAUSAS_MS.at(-1)!);
  });

  it('gravações ao mesmo tempo não se atrapalham', async () => {
    await Promise.all([
      salvarNota(db, nota),
      salvarCupomFoto(db, {
        loja: { nome: 'VERDURAO EXEMPLO' },
        dataEmissao: '2026-12-30',
        itens: [{ descricao: 'TOMATE', quantidade: 1, unidade: 'KG', valorUnitario: 10, valorTotal: 10 }],
      }),
    ]);
    expect(await listarNotas(db)).toHaveLength(2);
  });
});
