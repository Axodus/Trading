# IMP-16-R1 — Baseline consolidada

Estado: `DEV_CONSOLIDATED_REQUALIFICATION_BASELINE_VERIFIED` para revisão CTO. A qualificação nativa permanece pendente de autorização própria.

C01: o operador candidato incorpora a implementação FIX-14-R1 e usa `evaluate_hard_timeline` através de `timeline_from_files` em `hard-observed`, `timeline` e `audit`. Os três caminhos foram exercitados com fixtures offline. A regressão histórica, executada pelo avaliador integrado, preservou AUTH-08 FAIL, AUTH-11-R1 INCONCLUSIVE e reavaliação AUTH-13 PASS, com tolerância zero. O hash considera os bytes originais do fluxo.

C02: o extrator aplica explicitamente modo 0700 à raiz e 0755 aos diretórios internos, e confere os modos dos arquivos com o manifesto. Os testes com umask 022 e 077 verificaram todos os 825 arquivos e diretórios. Os bits de travessia e leitura para usuários não privilegiados foram verificados nos caminhos internos; a raiz privada não é atravessável por terceiros e o daemon futuro deve ter acesso apropriado ao contexto. Não houve teste Docker ou troca efetiva de identidade de usuário.

C03: `IDENTITY.json` referencia 825 arquivos de contexto e os arquivos de operador, extrator, helper e procedimentos. O operador verifica a identidade antes das ações operacionais; o extrator também confere sua identidade, o manifesto e o arquivo compactado. Divergência de arquivo foi testada. O manifesto e pacote devem ser conferidos usando seus hashes externos antes da instalação.

TypeScript 5.9.3 passou. Suites offline runtime, FIX-14, operadores e IMAGE-07 passaram, conforme logs incluídos. Os testes de operação do operador são simulações com componentes externos substituídos; não há resultado de imagem ou ensaio físico novo.

Global Coordination Handoff: workspace Trading/reconstruction; escopo correções C01–C03 e entrega consolidada; P0 depende de revisão CTO e autorização futura para build e campanha. Limites preservados: runtime FIX-15, evidências históricas, deadlines, ausência de Docker, captura pública, capital e publicação Git.
