import { lerChave } from '@dragometro/sefaz';
import type { Pendente } from '@dragometro/armazenamento';
import { useState } from 'react';
import { Linking, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { situacaoDaFila, useFila } from '../lib/FilaSefaz';
import { cores, espaco } from '../tema';

/** Cupons lidos que ainda esperam a consulta na SEFAZ. */
export default function FilaDeCupons() {
  const fila = useFila();
  return (
    <ScrollView contentContainerStyle={estilos.tela}>
      <Text style={estilos.texto}>{situacaoDaFila(fila)}</Text>
      <Text style={estilos.suave}>
        A SEFAZ parece limitar quantos cupons podem ser consultados em pouco tempo. O app consulta um por vez e espera
        quando ela para de responder. Os cupons ficam guardados: não precisa ler de novo. Deixe o app aberto para a fila andar.
      </Text>
      {fila.pendentes.map((p) => (
        <Cartao key={p.chave} pendente={p} />
      ))}
    </ScrollView>
  );
}

function Cartao({ pendente: p }: { pendente: Pendente }) {
  const fila = useFila();
  const [confirmar, setConfirmar] = useState<'tentar' | 'remover'>();
  const chave = lerChave(p.chave);
  const consultando = fila.consultando === p.chave;
  const emPausa = fila.estado.falhasSeguidas > 0 && fila.estado.proximaEm > Date.now();

  function tentar() {
    if (emPausa && confirmar !== 'tentar') return setConfirmar('tentar');
    setConfirmar(undefined);
    fila.tentarAgora(p);
  }

  return (
    <View style={[estilos.cartao, consultando && { borderColor: cores.dragao }]}>
      <Text style={estilos.texto}>
        Nota {Number(chave.numero)} · {chave.uf} · {chave.anoMes.split('-').reverse().join('/')}
      </Text>
      <Text style={estilos.suave}>
        {consultando ? 'Consultando agora...' : p.ultimoErro ? `Última tentativa: ${p.ultimoErro}` : 'Esperando a vez'}
        {p.tentativas > 0 ? ` (${p.tentativas} ${p.tentativas === 1 ? 'falha' : 'falhas'})` : ''}
      </Text>
      {confirmar === 'tentar' && (
        <Text style={[estilos.suave, { color: cores.dragao }]}>
          Insistir durante a pausa pode prolongar o bloqueio. Toque de novo para tentar mesmo assim.
        </Text>
      )}
      <View style={estilos.botoes}>
        <Botao texto="Tentar agora" onPress={tentar} desligado={fila.consultando !== undefined} />
        <Botao texto="Abrir no navegador" onPress={() => void Linking.openURL(p.url)} />
        <Botao
          texto={confirmar === 'remover' ? 'Confirmar remoção' : 'Remover'}
          onPress={() => (confirmar === 'remover' ? void fila.remover(p.chave) : setConfirmar('remover'))}
        />
      </View>
    </View>
  );
}

function Botao({ texto, onPress, desligado }: { texto: string; onPress: () => void; desligado?: boolean }) {
  return (
    <Pressable style={[estilos.botao, desligado && { opacity: 0.4 }]} onPress={onPress} disabled={desligado}>
      <Text style={estilos.botaoTexto}>{texto}</Text>
    </Pressable>
  );
}

const estilos = StyleSheet.create({
  tela: { padding: espaco(2), gap: espaco(1.5) },
  texto: { color: cores.texto, fontSize: 15, lineHeight: 21 },
  suave: { color: cores.textoSuave, fontSize: 13, lineHeight: 18 },
  cartao: {
    backgroundColor: cores.cartao,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: 'transparent',
    padding: espaco(1.5),
    gap: espaco(1),
  },
  botoes: { flexDirection: 'row', flexWrap: 'wrap', gap: espaco(1) },
  botao: {
    borderColor: cores.textoSuave,
    borderWidth: 1,
    borderRadius: 16,
    paddingHorizontal: espaco(1.5),
    paddingVertical: espaco(0.75),
  },
  botaoTexto: { color: cores.texto, fontSize: 13, fontWeight: '600' },
});
