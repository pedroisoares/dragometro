import { CameraView, useCameraPermissions, type BarcodeScanningResult } from 'expo-camera';
import { Link } from 'expo-router';
import { useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { situacaoDaFila, useFila } from '../lib/FilaSefaz';
import { cores, espaco } from '../tema';

type Leitura = { tipo: 'lido'; chave: string; jaSalvo: boolean } | { tipo: 'erro'; mensagem: string };

/**
 * Lê QR Codes em sequência. Cada cupom vai para a fila (`FilaSefaz`), que consulta a SEFAZ
 * aos poucos; a câmera continua aberta para o próximo.
 */
export default function LerCupom() {
  const fila = useFila();
  const [permissao, pedirPermissao] = useCameraPermissions();
  const [leitura, setLeitura] = useState<Leitura>();
  const [link, setLink] = useState('');
  // A câmera avisa o mesmo QR Code várias vezes por segundo: só o primeiro aviso conta.
  const ultimo = useRef('');

  async function processar(conteudoQr: string) {
    try {
      const { chave, resultado } = await fila.adicionar(conteudoQr);
      setLeitura({ tipo: 'lido', chave, jaSalvo: resultado === 'ja-salva' });
      setLink('');
    } catch (e) {
      setLeitura({ tipo: 'erro', mensagem: e instanceof Error ? e.message : String(e) });
    }
  }

  function daCamera({ data }: BarcodeScanningResult) {
    if (data === ultimo.current) return;
    ultimo.current = data;
    void processar(data);
  }

  // Câmera (se permitida) + campo para colar o link do QR Code + situação da fila.
  return (
    <View style={estilos.tela}>
      <View style={estilos.colar}>
        <TextInput
          style={estilos.campo}
          value={link}
          onChangeText={setLink}
          placeholder="ou cole aqui o link do QR Code"
          placeholderTextColor={cores.textoSuave}
          autoCapitalize="none"
          autoCorrect={false}
          onSubmitEditing={() => link && processar(link.trim())}
        />
        <Pressable style={[estilos.botao, { paddingHorizontal: espaco(2) }]} onPress={() => link && processar(link.trim())}>
          <Text style={estilos.botaoTexto}>Ler</Text>
        </Pressable>
      </View>

      <Link href="/chave" asChild>
        <Pressable style={estilos.semQr}>
          <Text style={{ color: cores.dragao, fontWeight: '600' }}>Cupom sem QR Code? Use a foto do cupom</Text>
        </Pressable>
      </Link>

      {leitura && <Aviso leitura={leitura} />}

      {permissao?.granted ? (
        <View style={estilos.tela}>
          <CameraView
            style={StyleSheet.absoluteFill}
            facing="back"
            barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
            onBarcodeScanned={daCamera}
          />
          <Text style={estilos.dica}>Aponte para o QR Code no rodapé do cupom. Pode ler vários seguidos.</Text>
        </View>
      ) : (
        <View style={estilos.centro}>
          <Text style={estilos.texto}>Para ler o QR Code, o Dragômetro precisa usar a câmera.</Text>
          {permissao && (
            <Pressable style={estilos.botao} onPress={pedirPermissao}>
              <Text style={estilos.botaoTexto}>Permitir câmera</Text>
            </Pressable>
          )}
        </View>
      )}

      {fila.pendentes.length > 0 && (
        <Link href="/fila" asChild>
          <Pressable style={estilos.fila}>
            <Text style={estilos.filaTitulo}>
              ⏳ {fila.pendentes.length} {fila.pendentes.length === 1 ? 'cupom' : 'cupons'} na fila ›
            </Text>
            <Text style={estilos.suave}>{situacaoDaFila(fila)}</Text>
          </Pressable>
        </Link>
      )}
    </View>
  );
}

/** O que aconteceu com o último cupom lido: guardado, já salvo, ou os dados dele quando a consulta termina. */
function Aviso({ leitura }: { leitura: Leitura }) {
  const { salvos } = useFila();
  if (leitura.tipo === 'erro') {
    return <Text style={[estilos.aviso, { color: cores.vermelho }]}>{leitura.mensagem}</Text>;
  }
  const salvo = salvos.find((s) => s.chave === leitura.chave);
  if (!salvo && !leitura.jaSalvo) {
    return <Text style={[estilos.aviso, { color: cores.verde }]}>✓ Cupom guardado na fila. Pode ler o próximo.</Text>;
  }
  return (
    <Link href={{ pathname: '/compras/[chave]', params: { chave: leitura.chave } }} asChild>
      <Pressable>
        <Text style={[estilos.aviso, { color: leitura.jaSalvo ? cores.textoSuave : cores.verde }]}>
          {leitura.jaSalvo ? 'Este cupom já estava salvo. Ver os itens ›' : `✓ ${salvo!.loja}: ${salvo!.itens} itens salvos. Ver ›`}
        </Text>
      </Pressable>
    </Link>
  );
}

const estilos = StyleSheet.create({
  tela: { flex: 1 },
  centro: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: espaco(3), gap: espaco(2) },
  colar: { flexDirection: 'row', gap: espaco(1), padding: espaco(2), paddingBottom: espaco(1) },
  semQr: { paddingHorizontal: espaco(2), paddingBottom: espaco(1.5) },
  campo: {
    flex: 1,
    color: cores.texto,
    backgroundColor: cores.cartao,
    borderRadius: 12,
    paddingHorizontal: espaco(1.5),
    paddingVertical: espaco(1),
  },
  dica: {
    position: 'absolute',
    bottom: espaco(6),
    alignSelf: 'center',
    color: '#fff',
    backgroundColor: 'rgba(0,0,0,0.6)',
    padding: espaco(1),
    borderRadius: 8,
  },
  aviso: { fontWeight: '600', paddingHorizontal: espaco(2), paddingBottom: espaco(1.5) },
  fila: { backgroundColor: cores.cartao, padding: espaco(2), gap: espaco(0.5) },
  filaTitulo: { color: cores.texto, fontWeight: '700' },
  texto: { color: cores.texto, fontSize: 15, textAlign: 'center' },
  suave: { color: cores.textoSuave, fontSize: 13 },
  botao: { backgroundColor: cores.dragao, borderRadius: 12, padding: espaco(2), alignItems: 'center' },
  botaoTexto: { color: cores.fundo, fontWeight: '700', fontSize: 16 },
});
