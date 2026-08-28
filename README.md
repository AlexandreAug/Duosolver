# DuoSolver — versão local gratuita

Extensão local para Chrome/Edge que executa os exercícios textuais de uma sessão já aberta do Duolingo até a tela final. As respostas são produzidas pelo Ollama no próprio computador: não há chave de API nem cobrança por exercício.

O painel mostra o desempenho como `acertos/tentativas (percentual%)`. Exercícios de áudio ou fala ignorados não entram no cálculo.

Quando uma questão exige intervenção humana, a execução é pausada e o botão principal muda para **Continuar**, preservando o progresso e retomando a partir do estado atual da página.

Telas comerciais de assinatura, planos, teste grátis ou pagamento são protegidas: a extensão não interage com seus controles e aguarda fechamento manual.
O fluxo rápido reduz pausas fixas, procura `Verificar` e `Continuar` ao mesmo tempo e usa respostas curtas do Ollama para avançar mais depressa.
Quando o Duolingo marca um erro, a tentativa rejeitada entra em uma lista de bloqueio persistente e a resposta oficial ganha prioridade. Erros consecutivos não pausam mais a execução; somente doze falhas da mesma correção indicam incompatibilidade técnica e pedem intervenção.
Nas questões de alternativa, o modelo só pode devolver literalmente uma opção disponível e as opções anteriormente rejeitadas são removidas das escolhas permitidas.
O banco de palavras aceita respostas curtas e botões com expressões completas; o tamanho da frase original não é mais usado para bloquear o envio.
Nos campos de escrita, a resposta fica em um buffer interno, o campo pode ser recuperado novamente se o React recriar a lacuna e a inserção segue a ordem de foco sem acessar a barra de URL ou a área de transferência do sistema.
Quando o Duolingo recria botões durante uma resposta, a extensão recupera o controle pelo texto, rótulo, tipo e posição originais, sem depender apenas do identificador temporário.
Antes de agir, a extensão confirma que a questão ainda é a mesma analisada pelo Ollama. Respostas de telas anteriores são descartadas e controles que mudaram acionam até oito releituras automáticas em vez de intervenção imediata.
O preenchimento não clica mais na frase de origem, bloqueia controles de tradução palavra por palavra e revisa respostas textuais com uma segunda checagem local antes de escrevê-las.
A memória usa uma identidade específica por tipo, frase, lacuna e opções. Após avançar, a extensão espera a tela realmente mudar; respostas rejeitadas são refeitas automaticamente com análise reforçada antes de solicitar intervenção.
O perfil de execução prioriza precisão: o Ollama usa raciocínio completo e contexto ampliado, enquanto alternativas, bancos de palavras e campos escritos recebem uma revisão independente antes da interação.
O modelo padrão de precisão é `qwen3:14b`; configurações antigas em `qwen3:4b` ou `gemma3:4b` são migradas automaticamente.

## 1. Preparar o Ollama no Windows

1. Instale o Ollama para Windows: <https://ollama.com/download/windows>.
2. Feche o Ollama pelo ícone ao lado do relógio, caso ele esteja aberto.
3. Abra o PowerShell e execute:

   ```powershell
   setx OLLAMA_ORIGINS "chrome-extension://kpnbnolpdmlllnajidifhcbdjcekcggn"
   ```

4. Abra o Ollama novamente pelo menu Iniciar.
5. No PowerShell, baixe o modelo gratuito recomendado:

   ```powershell
   ollama pull qwen3:14b
   ```

O download do modelo acontece somente uma vez. Ele ocupa alguns gigabytes e depois funciona localmente, inclusive sem internet.

## 2. Instalar a extensão

1. Abra `chrome://extensions` no Chrome ou `edge://extensions` no Edge.
2. Ative **Modo do desenvolvedor**.
3. Clique em **Carregar sem compactação** e escolha esta pasta.
4. Recarregue qualquer aba do Duolingo que já estava aberta.
5. Abra o painel da extensão e clique em **Testar Ollama**.
6. Abra uma lição, escolha a quantidade e pressione **Iniciar**.

## Privacidade e limites

- Texto e controles visíveis da atividade são enviados apenas para `127.0.0.1:11434`, no seu computador.
- Quando o Duolingo rejeita uma tradução e mostra **Resposta correta**, o DuoSolver guarda localmente a frase e a resposta preferida. Em repetições futuras, ele preenche textos e ordena bancos de palavras diretamente com a correção oficial, sem pedir outra tradução ao modelo. São mantidas no máximo 300 correções.
- Em **Complete a frase**, o DuoSolver identifica o campo da lacuna, produz a tradução completa e insere somente o trecho ausente. Os menus sobre palavras da frase são tratados como dicas de tradução e não como campos de resposta.
- Antes de preencher uma lacuna personalizada, o bot a focaliza e aguarda o Duolingo criar o receptor de teclado; campos renderizados fora do contêiner visual também são localizados.
- Se o receptor não for exposto diretamente, o bot percorre os controles na ordem de foco do TAB até encontrar um campo editável.
- Telas intermediárias, como **Mesmo quando erra, você ainda aprende!**, são atravessadas automaticamente sem serem contadas como um novo exercício.
- Nas questões de alternativas, todas as opções são avaliadas por texto e inseridas numa frase completa antes do clique; a posição da opção na lista não determina a escolha.
- Em bancos de palavras, uma única opção iniciada por maiúscula é usada como forte candidata ao começo da frase; com várias candidatas, a gramática decide.
- Nos bancos de palavras, duas análises completas e independentes verificam sentido, ordem, concordância e possíveis distratores antes dos cliques.
- Em traduções de inglês para português, a extensão prefere alternar o exercício para o banco de palavras do próprio Duolingo; a digitação fica como alternativa quando esse modo não está disponível.
- Exercícios cuja instrução exige ouvir ou falar são detectados antes do Ollama; a extensão usa imediatamente “não consigo ouvir/falar” ou, quando necessário, o controle explícito **Pular**.
- A presença de um alto-falante ou texto narrado não torna a atividade auditiva: instruções textuais como **Escreva em português** são resolvidas normalmente, mesmo quando também oferecem áudio.
- Quando o Duolingo exibe **Não posso ouvir/falar agora**, a extensão aciona essa opção antes de esperar pela leitura textual. Assim, desafios exclusivamente auditivos, inclusive **Combine os pares** com ondas sonoras, são ignorados imediatamente.
- Se o resultado correto/incorreto aparecer durante uma falha interna de interação, a tela de feedback tem prioridade: a extensão aprende a correção e pressiona **Continuar** sem pausar para intervenção.
- Questões de significado de uma única palavra ou expressão curta usam o `qwen3:4b` local com uma consulta compacta, sem raciocínio longo nem segunda revisão. O resultado fica em cache para que repetições sejam instantâneas; exercícios contextuais continuam usando o `qwen3:14b` e a análise completa.
- Lacunas curtas de escrita são ativadas com um clique antes da busca pelo receptor real de texto e usam a rota rápida local quando ainda não possuem erros registrados. Questões longas ou já rejeitadas continuam na análise completa.
- Respostas feitas manualmente também alimentam o aprendizado local. Ao retomar, a extensão captura o campo ou a sequência montada no banco de palavras; se o Duolingo mostrar feedback positivo, essa resposta passa a ser a preferência oficial para futuras ocorrências.
- Em frases com texto fixo antes ou depois da lacuna, o contêiner visual não é mais tratado como campo editável. A extensão ativa a lacuna, encontra o receptor interno e confirma a escrita após o React atualizar; se necessário, repete a entrada caractere por caractere.
- Nas histórias, seletores quadrados sem texto interno são associados ao rótulo vizinho. Controles de reprodução de áudio são excluídos dessa associação, permitindo resolver perguntas textuais como “Lily notices…” sem confundir o diálogo narrado com alternativas.
- O painel possui o modo persistente **Aprender no modo manual**. Com ele ligado, o script observa passivamente as atividades mesmo sem iniciar o bot, captura a resposta antes da verificação e só a grava após feedback positivo; quando houver erro, grava a correção oficial exibida pelo Duolingo. O monitor não clica, não preenche e não consulta o Ollama.
- Bancos de palavras com frases curtas, sem rejeições anteriores, usam uma única consulta compacta ao `qwen3:4b`, com exemplos de eliminação de sinônimos e ordem gramatical. A sequência passa por limites de tamanho, disponibilidade dos tokens e proteção contra seleção do banco inteiro; resultados suspeitos retornam ao fluxo rigoroso do `qwen3:14b`.
- Exercícios cuja instrução exige fala ou audição são tratados antes da busca por conteúdo textual. Se **Não posso falar/ouvir agora** ainda estiver desabilitado, a extensão aguarda apenas sua habilitação; depois do clique, verifica se apareceu **Continuar** ou se a atividade avançou diretamente, evitando a antiga espera de até 30 segundos por um estado inexistente.
- Ao recarregar ou atualizar a extensão, a instância antiga presente numa aba do Duolingo encerra silenciosamente. Operações pendentes de armazenamento são tratadas sem gerar o erro não capturado **Extension context invalidated**; recarregue a aba uma vez para instalar nela o novo script.
- Em histórias e diálogos, as telas de leitura avançam automaticamente; perguntas e escolhas são respondidas usando todo o texto visível da história.
- Durante histórias, a espera procura continuamente **Continuar** e atividades reais ao mesmo tempo. Telas narrativas são atravessadas sem entrar no contador nem exigir intervenção.
- Perguntas de história com alternativas embutidas na frase, como **Choose the option that means...**, reconhecem botões pequenos como opções e são enviadas ao resolvedor de múltipla escolha.
- Opções desenhadas como caixas separadas do texto usam rótulos acessíveis ou o texto do contêiner próximo. O conteúdo lido nas telas anteriores da história é preservado para perguntas como **What comes next?**.
- Frases com várias lacunas são preenchidas em rodadas: opções já selecionadas são preservadas e o resolvedor escolhe a próxima palavra até **Verificar** ser habilitado.
- A extensão não lê senha, cookies, microfone ou áudio.
- O processamento local usa memória e CPU/GPU; em computadores modestos, cada resposta pode demorar.
- O Duolingo pode alterar a interface. Os seletores em `content.js` podem precisar de ajuste.
- Use de acordo com os termos do Duolingo. Automatizar atividades reduz o valor pedagógico e pode afetar métricas, sequência ou conta.

## Diagnóstico

- **Ollama desconectado:** confirme que o aplicativo está aberto e reinicie-o depois de configurar `OLLAMA_ORIGINS`.
- **Erro HTTP 403:** confirme que a origem é exatamente `chrome-extension://kpnbnolpdmlllnajidifhcbdjcekcggn`, feche o Ollama pelo ícone ao lado do relógio e abra-o novamente.
- **Modelo ausente:** execute `ollama pull qwen3:14b`.
- **Erro da extensão:** abra `chrome://extensions`, encontre DuoSolver e inspecione o service worker.
