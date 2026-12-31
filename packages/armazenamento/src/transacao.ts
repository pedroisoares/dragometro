import type { BancoSQL } from './banco';

const ultima = new WeakMap<BancoSQL, Promise<unknown>>();

/**
 * Roda uma transação por vez em cada banco. A fila da SEFAZ grava em segundo plano enquanto
 * a pessoa usa o app; duas transações cruzadas na mesma conexão fariam uma desfazer a outra.
 * Não chame de dentro de outra `emTransacao` (ficaria esperando a si mesma).
 */
export function emTransacao(db: BancoSQL, tarefa: () => Promise<void>): Promise<void> {
  const anterior = ultima.get(db) ?? Promise.resolve();
  const esta = anterior.then(() => db.withTransactionAsync(tarefa));
  ultima.set(
    db,
    esta.catch(() => undefined),
  );
  return esta;
}
