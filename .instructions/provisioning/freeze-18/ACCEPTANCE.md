# AUTH-18 — Freeze da baseline DEV

**Estado:** `DEV_QUALIFIED_BASELINE_READY_FOR_COMMIT_REVIEW`
**Gate:** `CTO_TRADING_DEV_BASELINE_COMMIT_REVIEW`

## Decisão e identidade

O mandato CTO AUTH-18 registra o aceite da campanha AUTH-17 para `DEVELOPMENT_ONLY / OFFLINE_FIXTURE`. A imagem aceita é `sha256:e352b0f1614796f00874463d15bbbebf05f396d52e7f2ac1ff84797fe852fb65`. O pacote IMP-16-R1 tem SHA-256 `e07a4118ef019226929faed5ee467fe1e73e4c5ebacd99fbdcbc16c56cba4af3`; o pacote AUTH-17 tem SHA-256 `7b13e980ad7cc639135dc38f1d7ca3523a515875b30d35f0f6bc96b22e39c46b`. Ambos foram conferidos localmente.

A cópia do pacote de evidências está em `.instructions/provisioning/freeze-18/vault/AUTH-17-EVIDENCE.tar.gz`, fora do changeset proposto. O original permanece em `/var/tmp/ax17-evidence-z9OCfufi/AUTH-17-EVIDENCE.tar.gz`. A cópia IMP-16-R1 está em `.instructions/provisioning/imp-16-r1/IMP-16-R1-DELIVERY.tar.gz`, também fora do changeset. Ambos requerem armazenamento durável aprovado e posterior verificação do hash: `/var/tmp` e workspace local não são arquivo institucional permanente. Preservar igualmente todos os registros históricos.

O manifesto IMP-16-R1 passou na verificação de 833 arquivos. Uma compilação isolada TypeScript 5.9.3 reproduziu exatamente os 810 arquivos compilados presentes no contexto qualificado. O recibo canônico está em `.instructions/provisioning/auth-17/preparation-e5963f72219b4d9da5a5d56198a89411.json`.

## Evidência AUTH-17

A inspeção somente de leitura do pacote confirmou a imagem informada, image-check PASS com cleanup PASS e ausência CONFIRMED, terminal normal COMPLETED, falhas induzidas FAILED, hard-stop HARD_STOP e auditoria final com recursos próprios ausentes e preexistentes preservados. Os arquivos originais não foram alterados. O aceite é DEV, não autoriza produção.

## Reconciliação Git

- Workspace: `/home/axodus/Documentos/ChatGPT/Trading/reconstruction`.
- Branch: `dev`; HEAD e `origin/dev` local: `46b872690a9ca6c1ab56de4daf68a56458199bc7`.
- A branch `dev` no repositório configurado como origin, inspecionada diretamente sem fetch, é `0eb20c9c3b0cb5121ad1b65748fb47b890508925`, um commit à frente de `46b8726`. Esse commit altera somente 37 caminhos `unsloth_compiled_cache/`, incluindo locks e cache gerado; não há sobreposição de caminhos com o changeset DEV proposto. A referência local está desatualizada e não foi atualizada.
- Existem 12 arquivos rastreados modificados; nenhum arquivo rastreado excluído. Arquivos novos, evidências, toolchains e caches foram inventariados sem remoção.
- O changeset proposto completo e hashes individuais constam em `CHANGESET.txt`, `CHANGESET.json` e `NAME-STATUS.txt`. `DIFF-STAT.txt` foi gerado em índice Git descartável sob `/tmp`; o índice real permaneceu intocado. `DIFF-CHECK.log` registra saída vazia para `git diff --check` do changeset.
- Proposta: `feat(trading): freeze qualified offline DEV runtime baseline`.

O changeset inclui runtime DEV e contratos, integração de collector/gateway, testes, operador, manifesto e procedimentos. Exclui toolchain isolada, arquivos compilados `dist`, caches, pacotes binários e evidências de execução. Os 810 arquivos compilados devem ser reproduzidos pela toolchain canônica; o operador e verificador ainda exigem o contexto selado externamente armazenado no caminho indicado pelo manifesto. Uma clonagem apenas dos arquivos Git propostos não é suficiente para executar a campanha sem restaurar o contexto e as evidências versionadas externamente.

Uma varredura limitada por padrões de cabeçalhos de chaves privadas e nomes selecionados de segredos não encontrou ocorrências nos arquivos candidatos; não substitui revisão completa de segredos. A revisão também deve decidir a base de integração diante do avanço de origin e aprovar a política de guarda das evidências. Nenhum commit, push, merge, build ou nova campanha foi executado.

## Global Coordination Handoff

Workspace Trading/reconstruction; escopo freeze DEV AUTH-17 e proposta de changeset; P0 para revisão CTO. Validação: hashes dos dois pacotes, 833 identidades, recompilação idêntica de 810 arquivos, `git diff --check` em índice isolado. Dependências: decisão sobre a base `0eb20c9`, local durável para pacotes e aprovação de commit. Limites: imagens/campanhas históricas preservadas; sem alterações funcionais ou operação pública/financeira.
