# IMP-16 — Provisionamento candidato

Este procedimento prepara uma imagem candidata única que incorpora FIX-15 no runtime e mantém FIX-14 como avaliador independente do operador. É condicionado à autorização CTO de build. Não fazer pull: a referência base deve existir localmente com o digest exato.

## Pré-condições

1. Transferir `IMP-16-DELIVERY.tar.gz`; conferir o SHA-256 publicado no recibo da entrega e `DELIVERY-SHA256SUMS` antes de extrair.
2. Conferir `SHA256SUMS`, `BUILD-CONTEXT.json` e a identidade dos arquivos runtime. Preservar a imagem histórica `sha256:12102505a16a62387c04dc36722a9a28af4d822aa55d9a276d9051423a64e238` e registros AUTH-08/AUTH-11-R1/AUTH-13.
3. Confirmar que a base local corresponde a `docker.io/library/node@sha256:40168539433ce47c04c4106f8ca42aee6f493cff42c08dede9e1f2ca0398b05b`, plataforma `linux/amd64`. Se ausente ou divergente, interromper; este procedimento não autoriza pull.
4. Usar Python normal (assertions podem estar desabilitadas sem afetar os verificadores), usuário nativo não root, daemon local autorizado e recursos de host suficientes. Criar diretório novo e vazio para contexto e campanha.
5. A toolchain TypeScript 5.9.3 permanece fora do contexto e da imagem. O contexto contém somente os 825 caminhos da allowlist herdada: `dist/services/trading-core` e `trading-core/services/trading-core/runtime/binance-dev`.

## Gate A — Extração, identidade e build

Verificar o contexto completo, todos os caminhos, tipos de arquivo, modos e digests com o verificador explícito:

```bash
python3 -B .instructions/provisioning/imp-16-r1/verify_context.py \
  --destination /var/tmp/ax16-build-UUID
```

Registrar um UUID novo em `BUILD_ID` e usar a referência-base literal acima. O comando é documentado para autorização posterior; não foi executado nesta preparação.

```bash
docker --host unix:///var/run/docker.sock build \
  --platform linux/amd64 --pull=false --network none --progress plain \
  --build-arg NODE_BASE=docker.io/library/node@sha256:40168539433ce47c04c4106f8ca42aee6f493cff42c08dede9e1f2ca0398b05b \
  --label axodus.provisioning=imp16-$BUILD_ID \
  --iidfile /var/tmp/ax16-build-$BUILD_ID.image.iid \
  -f /var/tmp/ax16-build-$BUILD_ID/trading-core/services/trading-core/runtime/binance-dev/Dockerfile \
  /var/tmp/ax16-build-$BUILD_ID
```

O gate só passa com código zero, Image ID registrado, digest de base confirmado e verificação independente dos manifests. A imagem Trading anterior não deve ser removida ou retaggeada.

## Gate B — Image-check

Somente após Gate A PASS, criar root novo `/var/tmp/ax10-UUID`, inicializar operador 12, executar preflight, image-check da nova imagem e auditoria inicial. Exigir diagnóstico PASS, cleanup PASS, ausência CONFIRMED, isolamento dentro dos limites e preservação dos recursos preexistentes. Um resultado FAIL, INCONCLUSIVE ou erro interrompe a campanha.

## Fronteiras preservadas

Não executar pull adicional, build otimizado, imagem-check sem Gate A, campanha nesta etapa, rede pública, credenciais, ordens, operações financeiras, commit, push, merge ou deploy. Os passos A e B só ficam autorizados por aprovação CTO subsequente.

## Instalação e identidade IMP-16-R1

Extrair a entrega para uma cópia do workspace Trading em sua raiz, preservando os caminhos relativos do arquivo. Instalar os 825 arquivos do contexto no workspace de acordo com `context/BUILD-CONTEXT.json`; instalar os operadores e helpers `.instructions/runbooks` incluídos, o diretório `.instructions/provisioning/imp-16-r1` e seus procedimentos. O operador usa o caminho absoluto configurado `WORKSPACE` no próprio arquivo. A identidade `.instructions/provisioning/imp-16-r1/IDENTITY.json` é verificada antes de qualquer ação operacional; um arquivo ausente ou diferente bloqueia a execução. Conferir previamente o SHA-256 externo do pacote e do manifesto, pois o próprio manifesto não constitui raiz independente de confiança.

A raiz extraída do contexto permanece privada (0700). Os diretórios abaixo dela são 0755 e arquivos mantêm o modo declarado. A travessia da raiz depende da identidade do processo que lê o contexto; o processo Docker autorizado deve conseguir ler a raiz antes do build. Não mudar permissões de diretórios externos.
