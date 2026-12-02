# Changelog

## 0.61.0

- Melhora a precisão da IA local: os schemas pedem a frase completa e um raciocínio curto antes da resposta; o modo thinking usa a amostragem recomendada para o Qwen3 com orçamento de 4096 tokens; num_ctx fixo em 8192 evita recarregar o modelo e cortar o contexto das histórias; respostas cortadas (ERRO 213) ou com JSON inválido são repetidas automaticamente; a revisão final escreve a própria resposta e aprova pela concordância, sem depender só da confiança declarada; a terceira chamada é dispensada quando a revisão condicional já confirmou a resposta; o diagnóstico registra tokens, recargas do modelo e cortes; novo scripts/benchmark-models.js compara modelos com as respostas oficiais da memória.

## 0.60.29

- Prioriza preservar vidas com revisão final de toda resposta nova antes de agir; pausa sem insistir quando a revisão é incerta (ERRO 321) e interrompe após feedback incorreto (ERRO 417).

## 0.60.28

- Resolve pelo texto exercícios Forme a frase que você ouvir com banco de palavras, inclusive com três tokens e trecho fixo visível; evita ERRO 401 e cliques em Não posso ouvir agora nesses casos.

## 0.60.27

- Corrige espera presa em Lendo exercício por atualizações de buffers ocultos; preserva texto em recortes CSS visíveis, reduz leituras repetidas de layout e impede que falhas na recuperação deixem a execução sem erro.

## 0.60.26

- Corrige contexto de lacunas contaminado por cópias ocultas, buffers e texto auxiliar de medição; usa nós renderizados e ordem visual para extrair prefixo e sufixo.

## 0.60.25

- Reconhece inglês em prefixos curtos como We need, repara lacunas com trecho e frase completa validados em conjunto e exporta diagnóstico detalhado do ERRO 308.

## 0.60.24

- Repara traduções de lacunas que omitem ou parafraseiam o texto fixo antes do ERRO 308 e reconhece o inglês em trechos curtos como I left.

## 0.60.23

- Adiciona códigos estáveis no formato ERRO NNN - descrição às falhas da extensão e documenta os códigos em ERROS.md.

## 0.60.22

- Corrige traduções completas classificadas como lacuna quando o enunciado compartilha o contêiner do campo de resposta.

## 0.60.21

- Traduz a frase completa antes de extrair a lacuna, lê feedback fora de main e preserva correções oficiais para reaproveitamento na mesma frase.

## 0.60.20

- Não confunde cartões verificar/continue com botões de progresso; prioriza os controles do exercício.

## 0.60.19

- Retomada só verifica respostas preenchidas e retorna à resolução quando a atividade muda ou o campo fica vazio.

## 0.60.18

- Valida memória de lacunas antes de reutilizar, ignora campos invisíveis na captura, evita duplicação de contexto e limita tentativas por frase.

## 0.60.17

- Recuperação automática ampliada, reconhecimento dos rótulos de Verificar e envio da resposta já preenchida quando o botão habilita após uma falha.

## 0.60.16

- O resolvedor de banco de palavras agora faz a tradução frase a frase antes de ordenar os tokens, com revisão quando a sequência literal não corresponde à composição natural.

## 0.60.15

- Corrigida a leitura de exercícios “Complete the next phrase” com duas ou mais lacunas; o enunciado completo e o contexto narrativo agora chegam ao resolvedor.

## 0.60.14

- Incluído suporte a perguntas de compreensão de histórias com caixas de seleção, usando o texto da alternativa e o contexto narrativo visível.

## 0.60.13

- Respostas aprendidas com duplicações consecutivas de palavras agora são compactadas e reaproveitadas diretamente no banco de palavras, acelerando exercícios “Corrija o erro de antes”.

## 0.60.12

- Lacunas como “Complete a frase” agora inferem e mantêm o idioma-alvo pelo texto fixo ao redor do campo, evitando alternância PT-BR/inglês durante as tentativas.
- Memórias antigas sem direção não são reutilizadas quando a direção atual já foi identificada; isso evita repetir respostas mistas ou duplicadas.
- O botão **Verificar** continua sendo clicado quando apenas `aria-disabled` está desatualizado; o estado `disabled` nativo permanece como bloqueio real.

## 0.60.11

- Exercícios de história “Complete the next phrase” agora são classificados como banco de palavras, mesmo com lacunas inline, e usam somente os tokens visíveis.

## 0.60.10

- Adicionados indicadores de desempenho explicados no painel, logs agregados a cada minuto e relatório de desempenho no exportador.
- O apagamento da memória agora exige duas confirmações digitadas antes de remover respostas aprendidas.
- O idioma-alvo é enviado explicitamente ao modelo e respostas claramente no idioma errado são revisadas ou bloqueadas.

## 0.60.9

- Exercícios de banco de palavras em transição agora aguardam os cartões reais antes de acusar controles não reconhecidos; se a resposta já estiver montada, verificam diretamente.
- Exercícios de fala agora clicam imediatamente em **NÃO POSSO FALAR AGORA**, inclusive quando o Duolingo usa apenas `aria-disabled` no botão.
- O conteúdo do painel agora fica centralizado automaticamente e usa largura máxima responsiva ao redimensionar a lateral.
- O avanço após feedback agora aceita o botão **Continuar** quando o Duolingo usa `aria-disabled` sem desabilitar o clique real.
- A leitura de feedback agora reconhece variações de acerto/erro e atributos camelCase, mantendo o contador de feitos, acertos e percentual atualizado.

## 0.60.8

- Campos de lacuna agora removem repetições sucessivas do texto fixo e aguardam a habilitação de **Verificar** antes de solicitar intervenção.
- Exercícios “Combine os pares” com cartões de áudio agora clicam imediatamente em **NÃO POSSO OUVIR AGORA**, sem consultar o Ollama.
- O painel agora usa o Side Panel do Chrome, permanecendo aberto ao clicar fora e oferecendo o alfinete nativo do navegador.
- Adicionado suporte a lacunas com alternativas, como “Complete o espaço vazio”.
- Correções anteriores agora preservam o texto fixo ao redor da lacuna e escrevem somente o trecho ausente.

## 0.60.7

- Tokens de banco de palavras agora são comparados após normalização de entidades HTML, espaços invisíveis e duplicatas disponíveis.
- Uma resposta que contenha token ausente passa por revisão independente antes de ser executada.
- A versão do conteúdo é lida do manifesto em tempo de execução, evitando divergência após atualizações.

## 0.60.6

- Após uma resposta incorreta, aprende a correção oficial e clica em **Continuar** para seguir a lição.
- A resposta rejeitada continua registrada para impedir que seja repetida no mesmo exercício.

## 0.60.5

- Exercícios “Forme a frase que você ouvir” com banco de palavras agora são classificados e resolvidos como banco textual quando há tokens visíveis.
- Exercícios de áudio sem banco de palavras continuam sendo ignorados com segurança.

## 0.60.4

- Lacunas agora exigem texto fixo confiável antes/depois; a extensão bloqueia frases completas.
- Após resposta incorreta, a sessão pausa imediatamente para preservar tentativas limitadas.
- Contexto da lacuna também é recuperado de irmãos do editor inline.

## 0.60.2

- Reconhecimento de alternativas numeradas com número e texto em elementos separados, sem depender de espaço entre eles.
- Dicas de tradução continuam excluídas das alternativas.
- Verificação de versão entre aba e background, com instrução de recarga em vez de erro genérico.
- Diagnóstico de falhas agora inclui classificação e alternativas detectadas.


## 0.60.1

- Dicas de tradução e seus descendentes não são alternativas de resposta; removida a seleção de opções baseada apenas em tamanho e foco.
- Campos inline de um pixel são reconhecidos, e descendentes que herdam contenteditable não duplicam o campo.
- Eventos síncronos gerados pela escrita programática não simulam intervenção manual.
- Diagnóstico exportado inclui descritores de campos quando há falha, sem ler seus valores.
- Regressões para a frase "É essencial entender opiniões diferentes", incluindo editor com filhos e dicionário aberto.


## 0.60.0

- Pausa imediata por interação real do usuário, sem consumir seus eventos ou retomar sozinha.
- Aprendizado manual de acertos, erros sem correção e respostas oficiais, com captura antes do envio e suporte a Enter.
- Feedback negativo tem prioridade; resultados desconhecidos não contam como acerto.
- Escrita isolada em módulo, reconhecimento independente do enunciado e recuperação após recriação do campo.
- Correspondência de palavras preserva acentos; alternativas ambíguas de uma frase aprendida exigem nova análise.
- Cancelamento por mudança de exercício e verificações de execução após esperas e antes de ações.
- Memória gravada por fila no background, com deduplicação e preservação de registros antigos para exportação.
- Removido cache de previsões não confirmadas; primeira geração curta, sem raciocínio estendido, e modelo único por padrão.
- Painel com memória e diagnóstico local; testes de integração em navegador isolado.


## 0.59.0

- Separada a política de campos editáveis, com exclusão explícita de senhas e controles falsos.
- Adicionados testes de regressão para DOM, validação, memória, timeout e cancelamento.
- Adicionados timeout e cancelamento por aba às chamadas do Ollama.
- Removido o estado global de execução do armazenamento; o painel consulta somente a aba ativa.
- Revisões do modelo agora são condicionais a risco, confiança, reincidência e tamanho suspeito.
- Respostas digitadas e bancos de palavras usam sempre o modelo de precisão; as antigas rotas rápidas de tradução foram removidas.
- Extraídos protocolo compartilhado, cliente Ollama, validadores e política DOM para módulos próprios.
- Memória ampliada e enriquecida com recuperação de exemplos semelhantes.
- Removidas heurísticas rígidas que forçavam capitalização, terceira/primeira opção ou respostas específicas.
- Removido o limite configurável de exercícios; a execução termina junto com a sessão.
- O modelo escolhido pelo usuário deixa de ser substituído automaticamente por outro modelo.
- Atualizados documentação, manifesto e preparação do Ollama.

## 0.58.0

- Primeira versão pública do projeto.
