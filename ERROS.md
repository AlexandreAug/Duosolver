# Códigos de erro

As mensagens usam `ERRO NNN - descrição`. O código identifica a causa e permanece igual ao atravessar os módulos. Ao relatar uma falha, copie a mensagem completa.

| Código | Origem | Descrição |
| --- | --- | --- |
| ERRO 100 | `popup.js` | Abra uma atividade do Duolingo nesta aba. |
| ERRO 101 | `popup.js` | Informe o nome do modelo local. |
| ERRO 200 | `background-ollama.js` | O Ollama bloqueou a extensão (HTTP 403). Configure OLLAMA_ORIGINS e reinicie completamente o Ollama. |
| ERRO 201 | `background-ollama.js` | O Ollama excedeu o tempo máximo desta análise. |
| ERRO 202 | `background-ollama.js` | Análise local cancelada. |
| ERRO 203 | `background-ollama.js` | Ollama está ativo, mas falta o modelo ${model}. Execute: ollama pull ${model} |
| ERRO 204 | `background-ollama.js` | O modelo local não devolveu uma solução. |
| ERRO 300 | `background.js` | A aba está usando uma versão antiga do DuoSolver. Recarregue a extensão e a aba do Duolingo. |
| ERRO 301 | `background.js` | Não reconheci os controles deste exercício (${snapshot?.exerciseType \|\| "sem classificação"}). Exporte Memória e diagnóstico no painel para identificar o formato real. |
| ERRO 302 | `background.js` | Não encontrei um número válido de cartões para combinar. |
| ERRO 303 | `background.js` | O modelo não devolveu todos os pares da atividade. |
| ERRO 304 | `background.js` | O modelo repetiu ou inventou um cartão na associação. |
| ERRO 305 | `background.js` | O modelo não informou o texto para o campo da resposta. |
| ERRO 306 | `background.js` | A resposta gerada não está no idioma solicitado (${targetLanguage \|\| "idioma do exercício"}); tentativa bloqueada. |
| ERRO 307 | `background.js` | Não consegui identificar o texto fixo ao redor da lacuna; a resposta foi bloqueada para não preencher a frase inteira. |
| ERRO 308 | `background.js` | O modelo não produziu um trecho válido para a lacuna. |
| ERRO 309 | `background.js` | A revisão devolveu uma frase completa em vez do trecho da lacuna; tentativa bloqueada. |
| ERRO 310 | `background.js` | A primeira solução textual ficou vazia ou inválida. |
| ERRO 311 | `background.js` | A revisão local não produziu uma resposta textual válida. |
| ERRO 312 | `background.js` | Todas as alternativas disponíveis já foram rejeitadas pelo Duolingo; intervenção necessária. |
| ERRO 313 | `background.js` | O modelo não escolheu uma das alternativas disponíveis. |
| ERRO 314 | `background.js` | A tradução rápida não correspondeu a uma alternativa disponível. |
| ERRO 315 | `background.js` | O modelo não selecionou nenhuma palavra da resposta. |
| ERRO 316 | `background.js` | A resposta do banco não está no idioma solicitado (${requestedTargetLanguage(snapshot) \|\| "idioma do exercício"}); tentativa bloqueada. |
| ERRO 317 | `background.js` | O modelo repetiu uma resposta rejeitada pelo Duolingo. Uma nova análise é necessária. |
| ERRO 318 | `background.js` | O modelo não formou uma resposta com o banco de palavras. |
| ERRO 319 | `background.js` | O modelo usou uma palavra que não está disponível: ${answer} |
| ERRO 320 | `background.js` | Formato de solução local inválido. |
| ERRO 321 | `background.js` | A revisão não confirmou a resposta com segurança. Pausa antes de clicar ou preencher, sem insistir automaticamente. |
| ERRO 400 | `content.js` | Tela de assinatura ou pagamento detectada. Nenhuma opção foi selecionada; feche-a manualmente e pressione Continuar. |
| ERRO 401 | `content.js` | Exercício de áudio/voz detectado, mas o controle para ignorá-lo não ficou disponível. |
| ERRO 402 | `content.js` | Este exercício exige uma lacuna de escrita, mas não encontrei um campo editável inequívoco. As dicas de tradução foram ignoradas. |
| ERRO 403 | `content.js` | Não encontrei uma atividade textual aberta. |
| ERRO 404 | `content.js` | Exercício de áudio/voz detectado, mas não encontrei 'não consigo ouvir/falar' nem o botão Pular. |
| ERRO 405 | `content.js` | Não consegui resolver este tipo de exercício automaticamente. |
| ERRO 406 | `content.js` | O Duolingo recriou o controle oito vezes seguidas. Não consegui estabilizar esta atividade automaticamente. |
| ERRO 407 | `content.js` | O botão Verificar apareceu, mas não aceitou o clique automático. |
| ERRO 408 | `content.js` | O botão Verificar apareceu após Enter, mas não aceitou o clique automático. |
| ERRO 409 | `content.js` | A resposta exige outra interação, mas o botão Verificar ainda não foi habilitado. |
| ERRO 410 | `content.js` | Não encontrei o botão para continuar após a resposta. |
| ERRO 411 | `content.js` | A IA propôs ações demais; execução cancelada. |
| ERRO 412 | `content.js` | A IA tentou usar um controle de navegação; o clique foi bloqueado. |
| ERRO 413 | `content.js` | Ação desconhecida: ${action.type} |
| ERRO 414 | `content.js` | Feche a tela de assinatura manualmente. |
| ERRO 415 | `content.js` | O botão Continuar apareceu, mas não aceitou o clique automático. |
| ERRO 416 | `content.js` | Encontrei o aviso de saída, mas não o botão seguro para voltar à lição. |
| ERRO 417 | `content.js` | O Duolingo rejeitou a resposta. Pausa após aprender o feedback e aguarda retomada explícita para preservar vidas. |
| ERRO 500 | `content-writing.js` | Resposta de escrita vazia ou longa demais. |
| ERRO 501 | `content-writing.js` | Não encontrei um campo de resposta editável e inequívoco. |
| ERRO 502 | `content-writing.js` | O campo recusou a escrita. Revise a atividade e pressione Continuar. |
| ERRO 503 | `content-writing.js` | O campo foi recriado sem preservar a resposta. |
| ERRO 600 | `background-learning.js` | Feedback inválido. |

Os valores entre `${...}` representam detalhes variáveis da atividade.

Para o ERRO 308, **Exportar memória e diagnóstico** inclui `lastClozeDiagnostic`: contexto fixo detectado, idioma-alvo, enunciado e propostas inicial e reparada. Esses dados permitem distinguir falha de leitura da página de resposta incompatível do modelo.

## Falhas externas e de comunicação

- ERRO 109: falha ao carregar o painel da extensão.
- ERRO 210: conexão com o Ollama indisponível.
- ERRO 211: resposta HTTP inesperada do Ollama.
- ERRO 212: resposta JSON inválida do modelo.
- ERRO 213: o modelo atingiu o limite de tokens antes de terminar a resposta (a extensão tenta de novo uma vez automaticamente).
- ERRO 900: erro inesperado sem código específico; a descrição original é preservada.
