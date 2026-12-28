# IMP-16 — Campanha integrada de requalificação

Campanha única, nova e serializada, condicionada a Gate A (build e identidade) e Gate B (image-check) PASS. Usar exclusivamente o operador candidato `.instructions/provisioning/imp-16-r1/AXODUS-TRADING-IMP-16-R1-operator.py`, a imagem identificada no Gate A e um root novo `/var/tmp/ax10-UUID`. Nenhuma autorização consumida ou evidência histórica pode ser reutilizada como sessão.

Em todo o procedimento: preservar stdout/stderr e código de saída de cada comando. Cada ação seguinte depende de PASS da anterior. FAIL, INCONCLUSIVE, divergência de identidade ou erro de comando interrompe a progressão. Após interrupção, somente recovery escopado à sessão consumida pode prosseguir. Não repetir automaticamente cenário reprovado; não editar autorização ou deadline.

Defina `OP`, `ROOT` e `IMAGE` para os caminhos e o Image ID registrados. Cada invocação abaixo tem forma:

```bash
python3 -B "$OP" --root "$ROOT" [--case CASE_ID] ACTION [OPTIONS]
```

## Ordem única dos gates

1. **Build local:** executar o Gate A de `PROVISIONING.md`, sem pull; registrar Image ID, digest da base e proveniência.
2. **Image-check:** `init` → `preflight` → `image-check --image "$IMAGE"` → `audit`. Prosseguir somente com diagnóstico PASS, cleanup PASS, ausência CONFIRMED, limites de isolamento aprovados e inventário preexistente preservado.
3. **Operação normal:** `start --mode normal --image "$IMAGE"` → `inspect` → `gateway-check` → `wait` → `reuse` → `recover` → `recover`. Exigir terminal COMPLETED, artefatos COMPLETE, livros LIVE, trades presentes, nenhum recurso residual e reuso recusado. As duas recuperações devem preservar o mesmo terminal.
4. **Falha do supervisor:** `start --mode supervisor --image "$IMAGE"` → `fault --kind supervisor` → `wait` → `recover` → `recover`. Exigir terminal FAILED, motivo esperado, artefatos PARTIAL e recuperação sem alteração terminal.
5. **Falha do watchdog:** `start --mode watchdog --image "$IMAGE"` → `fault --kind watchdog` → `wait` → `recover` → `recover`. Exigir terminal FAILED por interrupção do watchdog, sem alteração dos contratos do supervisor.
6. **Limite de armazenamento:** `start --mode storage --image "$IMAGE"` → `fault --kind storage` → `wait` → `recover` → `recover`. Exigir limite detectado, terminal FAILED e ausência de sucesso retroativo.
7. **Falha do collector:** `start --mode collector --image "$IMAGE"` → `fault --kind collector` → `wait` → `recover` → `recover`. Exigir terminal FAILED / COLLECTOR_INTERRUPTED e integridade PARTIAL.
8. **Hard stop físico:** `start --mode hard --image "$IMAGE"` → imediatamente `hard-observed` → `timeline` → `recover` → `recover`. Exigir terminal HARD_STOP legítimo, enforcement FIX-09 comprovado, timeline PASS, tolerância posterior zero, observadores ativos até hardDeadline + 2 s, identidade física inequívoca, integridade PARTIAL, IDs removidos e deadline original preservado. Não converter CLEANUP_FAILED em HARD_STOP.
9. **Auditoria final:** `audit`. Deve rejeitar qualquer sessão fora dos resultados aceitos, inclusive uma sessão CLEANUP_FAILED recuperada. Exigir ausência de recursos próprios, lock e processos próprios; preservar containers/redes/volumes preexistentes.
10. **Fechamento:** consolidar Image ID, registros terminais, ledgers, recibos de recovery, timelines, inventários inicial/final e SHA-256 de cada evidência; emitir handoff para decisão CTO.

## Semântica do cleanup/recovery

O resultado original, a integridade original, o estado de recursos e o recibo de recovery são evidências distintas. `PASS_RECOVERY` comprova somente recuperação e ausência atuais; não implica sucesso operacional. A checagem final usa inventário estruturado e identidade completa. Ações destrutivas ficam limitadas a recursos cuja ownership e ID foram verificados. Falha de daemon, ownership, divergência, orçamento esgotado ou ausência não demonstrada é fail-closed.

## Sequenciamento e integridade

Executar uma sessão por vez. Após cada terminal/recovery, confirmar que os recursos próprios estão ausentes antes de iniciar outra. Nunca ultrapassar o deadline imutável. Manter supervisor e watchdog independentes. Preservar os originais AUTH-08, AUTH-11-R1, AUTH-13 e resultados FIX-14. Não executar captura pública, operações financeiras, commit, push, merge ou deploy.
