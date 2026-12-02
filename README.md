# DuoSolver

Extensão local para Chrome/Edge que resolve exercícios textuais de uma sessão aberta do Duolingo usando o Ollama no próprio computador. Não exige chave de API nem envia as respostas para um serviço externo.

> Aviso: automatizar atividades reduz o valor pedagógico e pode contrariar regras ou métricas do Duolingo. Use por sua conta e mantenha a extensão desativada em páginas que não sejam atividades.

## O que a versão 0.61.0 faz

- Executa até o fim da sessão, sem um limite artificial de exercícios.
- Mantém execução, pausa, progresso e cancelamento separados por aba.
- Mostra `acertos/exercícios (percentual%)` no painel.
- Resolve campos de texto, lacunas inline, bancos de palavras, alternativas, pares de tradução e perguntas textuais de histórias.
- Prioriza preservar vidas: respostas novas recebem revisão separada antes de qualquer ação. O revisor escreve a própria resposta antes de julgar; a proposta é aprovada quando as duas coincidem, ou quando o revisor a aprova como redação equivalente com confiança de pelo menos 90%. Caso contrário, pausa com `ERRO 321`, sem insistir automaticamente. Quando a revisão condicional com raciocínio já confirmou a primeira resposta, a revisão final é dispensada.
- Pede ao modelo a frase completa e um raciocínio curto antes da resposta, usa a amostragem recomendada para o modo thinking do Qwen3 e mantém `num_ctx` fixo em 8192 para não recarregar o modelo entre chamadas.
- Ao receber feedback incorreto, aprende a correção e pausa com `ERRO 417`. O botão **Continuar** do painel permite retomar após a conferência do usuário.
- Ignora rapidamente desafios que dependem exclusivamente de áudio ou fala; desafios com texto visível continuam sendo resolvidos.
- Enunciados “Forme a frase que você ouvir” com cartões textuais seguem pelo banco de palavras, mesmo com menos de quatro tokens. Quando já há um trecho fixo, escolhe apenas a continuação, sem repeti-lo nem clicar em “Não posso ouvir agora”.
- Aprende acertos, respostas rejeitadas e correções oficiais no modo manual, inclusive ao enviar com Enter.
- Pausa a automação ao detectar mouse, teclado ou digitação reais; só retoma quando você pressiona **Continuar** no painel.
- Reconhece campos de escrita mesmo com enunciados novos, preenche lacunas e confere o valor após recriações do campo.
- Extrai o texto fixo das lacunas a partir dos nós renderizados e da posição visual, excluindo medições, buffers e cópias ocultas usados pela página.
- A espera por uma atividade pronta usa o enunciado visível, para não ficar em “Lendo exercício” quando buffers ocultos são atualizados continuamente. Recortes CSS com área visível preservam o texto da lacuna.
- Recupera exemplos semelhantes da memória para orientar o modelo sem reutilizar cegamente a resposta anterior.
- Valida cada palavra do banco contra os cartões disponíveis, normalizando entidades HTML e espaços invisíveis antes de clicar.
- Cancela gerações antigas do Ollama quando a tela muda, a execução para ou uma nova solicitação substitui a anterior.
- Nunca trata senha, botão, contêiner visual ou simples `role="textbox"` como campo gravável. Só escreve em `input` textual nativo, `textarea` ou `contenteditable` real.
- Não interage com telas de assinatura, pagamento, saída da lição ou links de navegação.
- Informa explicitamente ao modelo o idioma-alvo e bloqueia respostas claramente produzidas no idioma errado.
- Exibe indicadores de desempenho agregados a cada minuto e inclui o relatório no exportador de memória e diagnóstico.
- Protege o apagamento da memória com duas confirmações digitadas; o histórico de desempenho não é apagado por esse botão.
- Resolve histórias com “Complete the next phrase” usando o banco de palavras e múltiplas lacunas inline.
- Mantém o idioma-alvo estável em lacunas sem instrução explícita, usando o texto fixo ao redor do campo e evitando reaproveitar memória antiga de direção incompatível.
- Trata `aria-disabled` transitório como estado visual nos botões de progresso e usa o `disabled` nativo para clicar automaticamente em **Verificar** e **Continuar**.
- Repara duplicações consecutivas em respostas antigas da memória antes de mapear o banco de palavras, evitando nova consulta lenta ao Ollama em exercícios de correção.
- Reconhece perguntas de compreensão de histórias com caixas de seleção, inclusive quando o controle visual é um quadrado sem texto interno; o rótulo vizinho é usado como alternativa.
- Preserva todas as linhas de enunciados “Complete the next phrase”, incluindo múltiplas lacunas, e envia o contexto da história ao resolvedor.
- Traduz bancos de palavras por composição de frase: primeiro decide a sentença natural no idioma-alvo e depois ordena os tokens, evitando traduções literais como “car red”.

## Requisitos

- Windows com Chrome ou Edge.
- [Ollama](https://ollama.com/download/windows).
- Modelo principal `qwen3:14b`. Você também pode escolher `qwen3:4b` no painel se preferir um modelo menor.
- Memória de vídeo suficiente para o modelo escolhido. Se `qwen3:14b` não couber, use um modelo menor no campo **Modelo**, com possível perda de precisão.

## Comparar modelos

Exporte **Memória e diagnóstico** no painel e, com o Ollama aberto, rode nesta pasta:

```powershell
node scripts/benchmark-models.js duosolver-memory.json qwen3:14b gemma3:12b
```

O script traduz as frases que o Duolingo já confirmou e mostra, por modelo, a taxa de acerto exato, o F1 de palavras, o tempo por frase e os tokens por segundo. Use `--think` para medir com raciocínio e `--limit 100` para mais frases. Com 16 GB de VRAM, bons candidatos são `qwen3:14b` (atual), `gemma3:12b` e `gpt-oss:20b`. Confira com `ollama ps` se o modelo está 100% na GPU.

## Preparar o Ollama

Abra o PowerShell nesta pasta e execute:

```powershell
.\configurar-ollama.ps1
```

O script localiza o Ollama mesmo quando ele não está no `PATH`, configura a origem fixa da extensão e mostra os comandos para baixar os modelos. Para baixá-los automaticamente:

```powershell
.\configurar-ollama.ps1 -PullModels
```

Depois de configurar a origem, encerre completamente o Ollama pelo ícone ao lado do relógio e abra-o novamente.

## Instalar a extensão

1. Abra `chrome://extensions` ou `edge://extensions`.
2. Ative **Modo do desenvolvedor**.
3. Clique em **Carregar sem compactação** e selecione esta pasta.
4. Recarregue as abas do Duolingo que já estavam abertas.
5. Abra uma atividade textual, clique no ícone do DuoSolver para abrir o painel lateral e clique em **Testar Ollama**.
6. Clique em **Iniciar**. Se você intervier manualmente, use **Continuar** para retomar a mesma sessão.

O painel lateral não fecha quando você clica na página. Use o alfinete nativo no topo do painel para fixar ou desafixar o ícone do DuoSolver na barra do Chrome; fechar o painel continua disponível pelo próprio Chrome.

O modo **Aprender no modo manual** vem ativado nesta atualização. Ele observa respostas e feedback sem clicar, digitar, mover o foco ou consultar o Ollama. Pode permanecer ligado enquanto você resolve atividades. Ao tocar ou digitar durante a automação, ela pausa e o aprendizado manual fica ativo nessa aba. Você pode concluir a atividade normalmente e só retomar a automação quando quiser, pelo botão **Continuar** do painel.

## Arquitetura

- `content.js`: máquina de estados da sessão, leitura da atividade e interação com a página.
- `content-dom.js`: política estrita para localizar campos realmente editáveis.
- `content-classifier.js`: classificação pura e testável dos formatos de exercício.
- `content-feedback.js`: separa acerto, erro e resultado desconhecido.
- `content-writing.js`: escrita em controles nativos/contenteditable, com cancelamento e verificação após recriação.
- `background-learning.js`: fila única de gravação, deduplicação de feedback e consulta à memória confirmada.
- `background.js`: roteamento dos tipos de exercício e construção das soluções.
- `background-ollama.js`: comunicação, timeout e cancelamento do Ollama.
- `background-validators.js`: decide quando uma segunda revisão realmente é necessária.
- `shared.js`: protocolo, modelos, normalização e recuperação de exemplos semelhantes.
- `popup.*`: painel lateral e estado da aba ativa.
- `tests/`: regressões de DOM, memória, validação, timeout e cancelamento.

## Como a precisão é protegida

1. A atividade recebe uma identidade baseada em tipo, frase, direção, lacuna e opções.
2. Uma correção exata conhecida tem prioridade.
3. Correções de exercícios semelhantes entram no prompt apenas como exemplos.
4. A resposta é validada contra os controles ainda disponíveis e contra respostas já rejeitadas.
5. Toda solução nova passa por uma revisão final separada antes de clicar ou preencher. Casos ambíguos ou de baixa confiança pausam sem nova tentativa automática de obter aprovação. Respostas oficiais já confirmadas e compatíveis podem ser reaproveitadas diretamente.
6. Antes de agir, a extensão confirma que a tela ainda é a mesma. Elementos recriados pelo React são reencontrados por características atuais, sem gravar identificadores no DOM.

A memória ativa mantém até 1.500 registros. As gravações de abas diferentes são serializadas para não sobrescrever o aprendizado. Resultados desconhecidos não são contados como acertos.

Registros de versões anteriores são preservados como legado no armazenamento e entram na exportação, mas não são executados automaticamente: o reconhecimento antigo podia classificar erros como acertos. Novos acertos e correções confirmados repovoam a memória ativa.

A extensão aprende respostas, não ajusta os pesos do modelo; portanto, deixar o bot funcionando melhora reaproveitamento de exercícios parecidos, mas não treina o `qwen3`.

## Desenvolvimento e testes

A extensão e os testes unitários não precisam de dependências de terceiros. Com Node.js instalado:

```powershell
npm test
npm run check
```

Ao preparar uma nova atualização, sincronize todos os arquivos de versão com `node scripts/bump-version.js X.Y.Z "descrição da alteração"`.

Para os testes de navegador, disponibilize o pacote `playwright` e Chrome no ambiente (ou defina `DUOSOLVER_BROWSER=msedge` para Edge) e execute `npm run test:browser`. O navegador é iniciado em modo headless, com perfil isolado e páginas de exercícios simuladas; nenhuma lição real nem Ollama real é utilizado.

Os testes usam objetos DOM controlados para garantir, entre outros casos, que senhas, botões com propriedade `value` e contêineres falsos nunca sejam escolhidos como destino de escrita.

## Velocidade e diagnóstico

- A primeira geração de tradução usa saída curta e think desativado; respostas novas recebem uma revisão final com raciocínio ativado. Isso aumenta o tempo de análise para priorizar precisão e preservar vidas.
- Respostas já confirmadas dispensam nova geração. Previsões não confirmadas não entram num cache de respostas corretas.
- Por padrão, a mesma escolha de modelo atende tradução e vocabulário, evitando alternar automaticamente entre dois modelos.
- O painel **Memória e desempenho** mostra a duração e o número de consultas da última análise e permite exportar ou apagar a memória.
- Em caso de falha, a exportação também inclui tipo, dimensões e atributos dos campos encontrados, sem seus valores.
- O diagnóstico guarda as últimas 100 análises com duração, tipo de exercício, modelos e número de consultas, sem o texto do exercício.

A duração real depende do modelo, do hardware e de ele já estar carregado. Os testes simulados verificam a redução de consultas; não constituem um benchmark da velocidade ou precisão do Ollama real.

## Privacidade e dados locais

- O texto visível da atividade é enviado somente para `127.0.0.1:11434`.
- A extensão não lê cookies, senhas, microfone ou o conteúdo de áudio.
- Correções, respostas manuais aceitas, preferência de modelo, escala da fonte e opção de monitoramento ficam em `chrome.storage.local`.
- O conteúdo de uma aba não compartilha estado de execução com outra aba.

## Diagnóstico

As falhas aparecem no formato `ERRO NNN - descrição`. Copie a mensagem completa ao relatar um problema. Consulte o catálogo em [ERROS.md](ERROS.md); os códigos são preservados entre a página, o background e o painel.

Lacunas com tradução incompatível com o texto fixo recebem uma tentativa adicional em formato próprio: o modelo devolve o trecho ausente e a frase completa em campos separados. Ambos precisam concordar com o texto fixo antes do preenchimento. Por exemplo, `We need` + `six apples` + `.` deve corresponder a `We need six apples.`. Se o reparo continuar incompatível, a extensão mantém o `ERRO 308` e não preenche o campo. A última falha desse tipo fica salva localmente em `lastClozeDiagnostic`, com contexto fixo, enunciado e propostas do modelo, e entra em **Exportar memória e diagnóstico**.

- **Ollama desconectado:** confirme que o aplicativo está aberto.
- **HTTP 403:** execute novamente `configurar-ollama.ps1`, encerre totalmente o Ollama e reabra-o.
- **Modelo ausente:** execute `ollama pull qwen3:14b` e, se escolher esse modelo no painel, `ollama pull qwen3:4b`.
- **Extensão atualizada durante uma lição:** recarregue a aba do Duolingo uma vez. A instância antiga encerra sem continuar usando um contexto inválido.
- **Interface do Duolingo mudou:** execute os testes e atualize primeiro os adaptadores de DOM; mudar apenas o prompt não corrige um campo ou botão que deixou de ser reconhecido.

## Segurança de manutenção

Ao alterar a interação com a página, mantenha estas regras:

- Nunca use um fallback genérico baseado apenas na existência da propriedade `value`.
- Nunca use a barra de endereço ou a área de transferência como mecanismo de preenchimento.
- Nunca clique em opções de assinatura, pagamento, saída ou navegação.
- Não transforme falha de reconhecimento em clique aleatório. Releia o DOM ou pause com uma mensagem específica.
