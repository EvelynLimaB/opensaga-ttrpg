# Instalando o OpenSaga (sem suporte)

O OpenSaga entra no canal de voz da sua mesa, grava a sessão, mostra **legendas ao
vivo** num canal de texto e, no fim, entrega a **transcrição com o nome de quem
falou**. A ata da sessão (o resumo escrito) é opcional e vem desligada — o
Apêndice explica como ligar.

Este guia é para quem **nunca mexeu com Discord bot, Docker ou terminal**. São
quatro etapas: preparar os arquivos e as contas, criar o bot no site do Discord,
rodar **um script** no seu computador, e fazer o primeiro teste no servidor.

> Tempo estimado: 20 a 40 minutos (a maior parte é download). Depois de instalar,
> os comandos podem levar **até ~1 hora** para aparecer no Discord na primeira vez.

**Três palavras que aparecem o tempo todo:**

- **imagem** — o bot já pronto, num arquivo só (`opensaga-image.tar`). Nada é
  compilado.
- **container** — essa imagem rodando. É o bot "ligado".
- **Podman** — o programa que liga e desliga o container para você.

> A analogia para aqui: o container não é um programa instalado no Windows. Ele
> roda dentro da máquina Linux que o Podman Desktop cria uma vez — e é por isso
> que o bot não aparece na lista de programas instalados, só nas configurações do
> Podman.

---

## O que você precisa antes de começar

1. **Windows** com [Podman Desktop](https://podman-desktop.io) instalado.
   - Baixe o instalador do Windows no botão **Download** do site, execute e siga
     **Next** até o fim. A instalação **pede permissão de administrador** (a tela
     azul do UAC) — aceite.
   - **Reinicie o computador depois de instalar** — o Podman precisa disso para
     ligar a máquina virtual.
   - Abra o Podman Desktop **uma vez**. Se ele pedir para instalar o **WSL2**,
     aceite; isso pode pedir **outro reinício**, e é normal.
   - **Espere a máquina aparecer como `Running`** na tela inicial do Podman. Só
     então feche a janela. Se fechar antes, o script falha com um erro de conexão.
   - Se aparecer erro de virtualização desabilitada, veja a tabela de falhas no fim
     deste guia.
   - Reserve **~5 GB livres** em disco: o download é 277 MB e a imagem ocupa mais
     que isso depois de carregada.
2. **Os arquivos**, todos numa pasta só (sugestão: `C:\OpenSaga`):
   - `opensaga-image.tar` (a imagem do bot, ~277 MB);
   - `setup.ps1` e `.env.example`;
   - `OpenSaga-GM-Setup-1.0.0.exe` — só se você vai usar o app do mestre.
3. **Conta no Discord** que seja dona do servidor, ou com a permissão
   **Gerenciar Servidor**. Sem isso os comandos `/record` e `/pair` são recusados.
4. **Conta na Deepgram** (<https://console.deepgram.com>). Tem crédito inicial;
   depois é cobrado por uso. Se o crédito acabar, a transcrição para e o resto
   continua funcionando.

### De onde baixar cada arquivo

Tudo sai da mesma página: <https://github.com/EvelynLimaB/opensaga-ttrpg/releases>.
"*Assets*" é a lista de arquivos que abre embaixo de cada versão.

| Versão | Arquivo | Para quê |
| --- | --- | --- |
| `v1.0.2` | `opensaga-setup.zip` | contém `setup.ps1`, `.env.example` e este guia |
| `v1.0.2` | `opensaga-image.tar` | o bot (277 MB) |
| `v1.0.0-gm-app` | `OpenSaga-GM-Setup-1.0.0.exe` | o app do mestre |

Links diretos:

- setup: <https://github.com/EvelynLimaB/opensaga-ttrpg/releases/download/v1.0.2/opensaga-setup.zip>
- imagem: <https://github.com/EvelynLimaB/opensaga-ttrpg/releases/download/v1.0.2/opensaga-image.tar>
- app: <https://github.com/EvelynLimaB/opensaga-ttrpg/releases/download/v1.0.0-gm-app/OpenSaga-GM-Setup-1.0.0.exe>

**Monte a pasta assim:**

1. Crie a pasta `C:\OpenSaga`.
2. Baixe o `opensaga-setup.zip`, clique com o botão direito → **Extrair tudo** e
   escolha `C:\OpenSaga` como destino.
3. Baixe o `opensaga-image.tar` e **mova** para `C:\OpenSaga`. **Não** extraia e
   não abra o `.tar` — ele é usado como está.

**Critério:** ao abrir `C:\OpenSaga`, você vê lado a lado `setup.ps1`,
`.env.example` e `opensaga-image.tar`.

---

## Parte 1 — Criar o bot no Discord

1. Abra <https://discord.com/developers/applications> e clique em **New Application**.
   Dê um nome (ex.: `OpenSaga`) e confirme.
2. No menu da esquerda, **Bot** → **Reset Token** → **Copy**.
   O token aparece **uma única vez**. Cole num lugar seguro por alguns minutos:
   o script vai pedir.
3. Ainda em **Bot**, em **Privileged Gateway Intents**, ligue
   **MESSAGE CONTENT INTENT**. É o que permite o bot ler o comando que o app do
   mestre manda no canal de controle; sem isso os atalhos são ignorados.
   Salve (**Save Changes**).
4. Em **General Information**, copie o **Application ID** — é o número no topo da
   página, logo abaixo do nome do app. É o mesmo valor que o `.env` chama de
   `DISCORD_CLIENT_ID`.
5. Em **OAuth2 → URL Generator**:
   - em **Scopes**, marque `bot` e `applications.commands`;
   - em **Bot Permissions**, marque:
     `View Channels`, `Send Messages`, `Read Message History`, `Attach Files`,
     `Embed Links`, `Manage Channels`, `Manage Webhooks`, `Manage Messages`,
     `Connect`, `Speak`;
   - copie a URL gerada no fim da página, abra no navegador, escolha o servidor e
     autorize. O Discord vai avisar que o bot pede permissões amplas — é esperado.
   - **Critério de sucesso:** o bot aparece na lista de membros do servidor (vai
     ficar offline até você rodar o script, na Parte 2).
   - **Manage Channels** e **Manage Webhooks** servem para o `/pair` criar o canal
     privado e o webhook sozinho. **Manage Messages** é o que permite apagar cada
     comando já processado nesse canal, em vez de acumular mensagens. Sem elas dá
     para criar o canal à mão, e o próprio `/pair` explica como.
6. Crie uma chave na Deepgram: <https://console.deepgram.com> → **API Keys** →
   **Create Key** → copie.

Você agora tem três valores: **token do bot**, **Application ID** e **chave
Deepgram**. Não cole nenhum deles em canal público.

---

## Parte 2 — Rodar o script

1. Abra o **PowerShell**: menu Iniciar → digite `PowerShell` → Enter.
   (Serve o PowerShell normal; não precisa ser administrador.)
2. Leve o PowerShell até a pasta dos arquivos. Digite `cd ` **com espaço no fim** e
   arraste a pasta para a janela, ou digite o caminho:

   ```powershell
   cd "C:\OpenSaga"
   ```

   Aperte Enter. **Critério:** o começo da linha passa a terminar em
   `...\OpenSaga>`. Se continuar em `C:\Users\seu-nome>`, o caminho não entrou.

3. Rode o script — na primeira vez, **só este comando**:

   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File setup.ps1
   ```

   Se der erro, **não feche a janela**: o texto vermelho é o diagnóstico.

   Alternativa: clique com o botão direito em `setup.ps1` → **Mostrar mais opções**
   → **Executar com PowerShell**. No Windows 11 esse item nem sempre aparece, por
   isso o caminho acima é o recomendado.

   As duas linhas abaixo são **opcionais** — servem para ver as opções e simular a
   instalação sem alterar nada:

   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File setup.ps1 -Help
   powershell -NoProfile -ExecutionPolicy Bypass -File setup.ps1 -WhatIf
   ```

4. O script pergunta, **uma de cada vez**, o token, o Application ID e a chave
   Deepgram. **Nada aparece na tela enquanto você cola** — é intencional; cole com
   `Ctrl+V` e aperte Enter. Se já existir um `.env`, ele mostra "(Enter mantém o
   valor atual)" e você pode só apertar Enter.

O script então:

| Etapa | O que acontece | Como saber que deu certo |
| --- | --- | --- |
| podman | confere se o Podman está instalado | `ok podman encontrado` |
| imagem | carrega `opensaga-image.tar` | `ok imagem carregada` |
| `.env` | cria o arquivo de configuração | `ok .env criado` |
| pastas | cria `data\` e `recordings\` | `ok criada ...` |
| container | sobe o bot com reinício automático | `ok container em execucao` |
| comandos | registra os comandos do Discord | `ok comandos registrados` |

No fim ele imprime os próximos passos. **Os valores que você digitou nunca são
mostrados de novo.**

5. **Faça o bot voltar sozinho depois de reiniciar o PC.** O container tem
   reinício automático, mas a máquina virtual do Podman só sobe se o Podman
   Desktop iniciar junto com o Windows: nas configurações do Podman Desktop,
   procure **Start at login** (iniciar com o Windows) e ative.
   **Critério:** reinicie o computador, abra uma janela nova do PowerShell (menu
   Iniciar) e rode `podman ps`. Deve aparecer um container chamado `opensaga`
   com status `Up` — em português, "Em execução".

---

## Apêndice — transcrição avançada (Deepgram ou local)

> **Se você só quer o padrão, ignore este apêndice.** A instalação normal já usa
> Deepgram para tudo. Mexer aqui é opcional e para quem quer rodar sem custo.

A transcrição tem dois caminhos independentes no `.env`:

- `STT_LIVE_PROVIDER` — legendas **ao vivo** durante a gravação (`deepgram` ou `off`).
- `STT_BATCH_PROVIDER` — transcrição **final**, depois de parar (`deepgram` ou `local`).

O modo `local` conversa com qualquer servidor de áudio compatível com a API da
OpenAI (`POST {WHISPER_BASE_URL}/audio/transcriptions`): `faster-whisper-server`,
`whisper.cpp server`, LocalAI, OpenAI e Groq. O servidor precisa estar rodando
**antes** de usar `/stop`; o bot envia WAV multipart e recebe `verbose_json` com
segmentos. Nada é enviado para a Deepgram nesse modo.

| Receita | `STT_LIVE_PROVIDER` | `STT_BATCH_PROVIDER` | `WHISPER_*` | `DEEPGRAM_API_KEY` | O que acontece |
|---|---|---|---|---|---|
| **Padrão** | `deepgram` | `deepgram` | ignorado | obrigatória | Legendas ao vivo + transcrição final na Deepgram. |
| **Híbrido** | `deepgram` | `local` | configurado | obrigatória (só para as legendas) | Legendas ao vivo na Deepgram; transcrição final grátis no servidor local. |
| **Tudo local** | `off` | `local` | configurado | não precisa | Sem legendas ao vivo; gravação e transcrição final funcionam 100% locais. |

> **Atenção:** `STT_LIVE_PROVIDER=off` significa **sem legendas ao vivo** — a
> sala não recebe as mensagens de legenda durante a sessão. A gravação dos
> arquivos e a transcrição final continuam normais.

Exemplo de "tudo local" no `.env` (com `faster-whisper-server` na porta 8000):

```dotenv
STT_LIVE_PROVIDER=off
STT_BATCH_PROVIDER=local
WHISPER_BASE_URL=http://127.0.0.1:8000/v1
WHISPER_MODEL=whisper-1
WHISPER_API_KEY=
WHISPER_LANGUAGE=
```

`WHISPER_LANGUAGE` vazio = autodetecção. `WHISPER_API_KEY` vazio = nenhum
cabeçalho `Authorization` (servidor puramente local); preencha apenas se o seu
provedor exigir chave (OpenAI, Groq).

> **Rodando no container:** dentro dele, `127.0.0.1` é o próprio container, não o
> seu PC. Para alcançar o servidor de whisper na máquina, use
> `WHISPER_BASE_URL=http://host.containers.internal:8000/v1` (Podman) ou
> `http://host.docker.internal:8000/v1` (Docker). O `127.0.0.1` do exemplo acima
> vale quando o bot roda direto com Node, sem container.

### Como verificar o STT local (para quem for testar)

O modo `local` ainda **não foi testado contra um servidor real** — só contra
testes automatizados. Qualquer servidor que exponha
`POST /v1/audio/transcriptions` com `verbose_json` serve; dois caminhos comuns:

- `faster-whisper-server` (container, CPU ou GPU);
- `whisper.cpp` no modo `server`.

1. Suba o servidor e confirme que ele responde:

   ```bash
   curl -s -X POST http://127.0.0.1:8000/v1/audio/transcriptions \
     -F file=@teste.wav -F model=whisper-1 -F response_format=verbose_json
   ```

   Se vier JSON com `segments`, o endpoint está pronto.

2. No `.env`, use `STT_BATCH_PROVIDER=local` e aponte `WHISPER_BASE_URL` para o
   endereço certo (veja a nota do container acima).

3. Faça uma gravação curta: `/record` num canal de voz, fale por um minuto,
   `/stop`. Confira em `recordings\<sessão>\`:

   - `transcript.srt` existe e tem falas;
   - os rótulos `[Personagem]` batem com os atalhos do app;
   - os tempos do SRT crescem coerentes com a sessão.

4. O que vale medir e reportar: tempo por bloco de 5 minutos, qualidade em nomes
   próprios em pt-BR, e se o offset dos segmentos fecha com a timeline (um erro
   de deslocamento aparece como falas atribuídas ao personagem errado).

Se algo falhar, o log do bot mostra `[Transcription]` com o provider usado e o
erro do servidor — é o que colar numa issue.

## Parte 3 - Primeiro uso no Discord

1. Crie dois canais de **texto** no servidor: clique no **+** ao lado de uma
   categoria → **Canal de texto**.
   - `legendas` — minúsculo, sem acento;
   - `transcrição` — exatamente assim, com acento (é o padrão do `.env`).

   O `#` é só como o Discord exibe o canal; não digite ele no nome. Se preferir
   outros nomes, ajuste `LIVE_CAPTIONS_CHANNEL_NAME` e `TRANSCRIPT_CHANNEL_NAME` no
   `.env`. Sem `#legendas`, o bot avisa e continua gravando.
2. **Conecte-se** ao canal de voz. Depois, num canal de **texto**, digite `/record`
   e **não** aperte Enter ainda: o Discord abre dois campos.
   - escolha o canal de voz na primeira lista;
   - escolha o nome da campanha na segunda.

   A forma escrita do comando é `/record channel:<canal> name:<campanha>`; os
   `<...>` não se digitam — servem só para indicar o que vai ali.

   A segunda lista vem de `RECORD_MEETING_NAMES` no `.env`, que por padrão traz só
   `UNNAMED-MEETING`. Para usar o nome da sua campanha:
   1. abra `C:\OpenSaga\.env` com o **Bloco de Notas** (botão direito →
      **Abrir com** → Bloco de Notas);
   2. troque a linha por `RECORD_MEETING_NAMES=UNNAMED-MEETING,MinhaCampanha`
      (vírgula, sem espaço, até 25 nomes);
   3. ao salvar, confirme que o nome continua **`.env`** e não `.env.txt`
      (no Bloco de Notas, escolha "Todos os arquivos" no tipo e digite o nome
      completo, ou use "Salvar como" e mantenha `.env`);
   4. rode o `setup.ps1` de novo. O `.env` existente é **preservado** — o script só
      atualiza as três credenciais, e você pode apertar Enter em cada uma para
      manter o valor atual.

   **Critério:** depois de recriar o container, `/record` mostra `MinhaCampanha` na
   segunda lista.
3. Fale normalmente. As legendas aparecem em `#legendas`; a primeira vez pode
   demorar alguns segundos.
4. Digite `/stop`, escolha o canal de voz na lista e envie. O bot encerra, transcreve
   e posta a transcrição e o caminho da pasta da sessão. O áudio vai anexado quando
   cabe no limite do Discord; de qualquer forma, tudo fica em `recordings\` no seu PC.

> **Seu PC é o servidor.** Deixe o computador ligado, na tomada e configurado para
> **não suspender** durante a sessão (Configurações → Sistema → Energia → Suspender:
> **Nunca**). Se ele dormir, a gravação morre no meio e o arquivo fica incompleto.

> Se ninguém falar por cerca de **20 minutos**, o bot sai e encerra sozinho. O
> tempo é configurável em `SILENCE_TIMEOUT_MINUTES` (0 desliga esse limite).

### Ligar o app do mestre (opcional)

1. Instale o `OpenSaga-GM-Setup-1.0.0.exe` e abra. Se o Windows mostrar
   "O Windows protegeu o seu PC", clique em **Mais informações** →
   **Executar assim mesmo**. O app fica na bandeja do sistema, perto do relógio
   (pode estar escondido no **^**).
2. No Discord, rode **`/pair`** num canal de texto. Você precisa ser dono do
   servidor ou ter **Gerenciar Servidor**.
3. O bot cria o canal privado **`#opensaga-control`** (só o bot e você veem) e
   responde com um bloco de texto (só você vê). O código é **a linha que começa com
   `ocrpair:`** — copie ela inteira, sem espaços.
4. Na janela do app, clique em **Import**, cole o código e confirme.
5. Pronto: os atalhos do app trocam o personagem que está falando, e as legendas
   saem com o nome certo.

| Atalho | Ação |
| --- | --- |
| `Ctrl+Alt+0` | voltar para o Mestre/Narrador |
| `Ctrl+Alt+1` … `Ctrl+Alt+9` | personagem no slot 1–9 |
| `Ctrl+Alt+N` | criar um NPC |
| `Ctrl+Alt+R` | reenviar o último comando que falhou |

O código funciona como uma senha: não publique. Se vazar, rode `/pair` de novo.
Para trocar também o segredo, apague `data\control-secret`, reinicie o container
(`podman restart opensaga`) e rode `/pair` de novo — sem o reinício o segredo
antigo continua valendo.

---

## Se algo falhar

| Sintoma | O que fazer |
| --- | --- |
| "podman não foi encontrado" | Instale o Podman Desktop, abra uma vez, feche e abra o PowerShell de novo. |
| "Cannot connect to Podman" ou máquina parada | Abra o Podman Desktop e **espere a máquina ficar `Running`** na tela inicial. Depois rode o `setup.ps1` de novo. |
| "a execução de scripts foi desabilitada" | Rode o comando da Parte 2 com `-ExecutionPolicy Bypass` (o `-Help`/`-WhatIf` também precisam). |
| O Podman pede WSL2 ou fala em virtualização | Aceite instalar o WSL2 (pode pedir outro reinício). Se disser que a virtualização está desabilitada, reinicie e ative **Virtualization** (Intel) ou **SVM** (AMD) na BIOS — sem isso o Podman não liga a máquina virtual. |
| "A imagem ... não existe" | Confirme que `opensaga-image.tar` está na mesma pasta do `setup.ps1`. Se o erro citar outra tag, veja o nome real com `podman images`. |
| "o registro dos comandos falhou" | Token ou Application ID errado. Rode o script de novo e cole os valores atuais quando ele perguntar. |
| Não sei onde digitar os comandos `podman ...` | Menu Iniciar → `PowerShell` → Enter. Pode ser de qualquer pasta. |
| O Windows bloqueou o instalador do app | Clique em **Mais informações** → **Executar assim mesmo**. |
| Container para logo em seguida | `podman logs --tail 50 opensaga`. Erros comuns: `Missing required env vars` (faltou algo no `.env`) ou token inválido (gere um novo no portal e rode o script de novo). |
| `/record` não aparece no Discord | Os comandos globais podem levar até ~1 hora para propagar na primeira vez. Reinicie o app do Discord. |
| `/record` diz que falta permissão | Você precisa ser dono do servidor ou ter **Gerenciar Servidor**, ou receber acesso com `/record-access grant` de um admin. |
| `/record` não deixa escolher o nome da campanha | A lista vem de `RECORD_MEETING_NAMES` no `.env`. Ajuste, salve e rode o `setup.ps1` de novo (o `.env` é preservado). |
| Bot entra mas não grava áudio | Faltou **Connect/Speak** nas permissões do convite; convide de novo com a URL do passo 1.5. |
| `/pair` diz que faltam permissões | Dê **Manage Channels**, **Manage Webhooks** e **Manage Messages** ao bot, ou crie um canal privado e coloque `CONTROL_CHANNEL_ID=<id>` no `.env`. Para copiar o ID: Configurações do Discord → **Avançado** → ligue **Modo Desenvolvedor**; depois clique com o botão direito no canal → **Copiar ID**. |
| Mensagens se acumulam em `#opensaga-control` | O bot não consegue apagar os comandos que já processou. Dê **Manage Messages** ao bot naquele canal (ou reconvide com a permissão do passo 1.5) e rode `/pair` de novo. |
| Já tinha o bot instalado antes desta versão | O convite antigo não dava **Manage Channels**, **Manage Webhooks** nem **Manage Messages**. Reconvide com a URL do passo 1.5, ou crie o canal de controle à mão (linha do `/pair` acima). |
| Não veio a ata da sessão | A ata é opcional e vem desligada por padrão. Veja o Apêndice para ligar um provider, ou use `tools\recap-opencode.ps1` se você já usa OpenCode. |
| Bot some depois de reiniciar o PC | Ative **Start at login** no Podman Desktop (Parte 2, passo 5). |
| Quero ver/editar a configuração | Abra `.env` com o Bloco de Notas e edite. Depois rode o `setup.ps1` de novo: ele faz backup (`.env.bak-<data>`), mantém o que você mudou e só reescreve as três credenciais. |

### Onde ficam as coisas

- **`.env`** — configuração e segredos (backups: `.env.bak-<data>`).
- **`data\`** — estado do bot: personagens, DM por servidor, canal de controle e o
  segredo gerado automaticamente (`data\control-secret`).
- **`recordings\`** — áudios e transcrições.
- **Container**: `podman logs --tail 50 opensaga`, `podman restart opensaga`,
  `podman stop opensaga`.

> Backup: copiar `data\` e `recordings\` é suficiente. **Não** publique `.env`,
> `.env.bak-*` nem `data\control-secret`.
