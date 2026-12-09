# Puxando mudanças do OpenRecapper

O OpenSaga é um **fork duro** do OpenRecapper: a divergência é intencional e
grande (18 commits, 79 arquivos, ~5 mil linhas removidas, todas as superfícies
renomeadas). Por isso **nunca se faz merge nem rebase do upstream inteiro** — cada
mudança relevante é trazida commit a commit.

## Remote

```bash
git fetch openrecapper
```

`openrecapper` aponta para `EvelynLimaB/openrecapper`, onde vive o bot mantido
(1.4.0). O `upstream` (`The-Yak-Collective/openrecapper`) é a origem histórica e
está parado na 1.2.0.

## Procedimento

```bash
git fetch openrecapper
git log --oneline openrecapper/main --not main   # o que existe lá e não aqui
git show <sha>                                   # leia antes de aplicar
git cherry-pick -x <sha>                         # -x registra de onde veio
```

Se conflitar, resolva à mão e rode a verificação. Se for uma feature de reunião,
**descarte** em vez de resolver.

## O que vale puxar

- correções de voz e transcrição;
- segurança e dependências;
- mudanças de protocolo do Discord (DAVE, intents, gateway);
- performance de áudio.

## O que não deve voltar

- Grapevine, `/opensaga-issue`, R2/S3, e-mail e o resumo de reunião — removidos de
  propósito;
- o rebrand: nomes, canal `#opensaga-control`, appId e imagem;
- as seções de docs que voltaram a prometer features de reunião.

## Divergências intencionais

Deixadas de propósito; não são dívida e não devem ser "consertadas" num sync:

| Mudança | Motivo |
|---|---|
| `OpenRecapper` → `OpenSaga` em todas as superfícies | identidade do produto |
| features de reunião removidas | foco em mesa de RPG |
| `/recap` (map-reduce, validação, providers) | a ata de campanha |
| `STT_LIVE_PROVIDER` / `STT_BATCH_PROVIDER` | transcrição local |
| Dockerfile multi-stage | 773 MB → 290 MB |
| `MessageContent` restaurado e status de entrega corrigido | bugs encontrados em campo |
| `tools/` e `gm-app/` | o que é realmente nosso |
| Setup/GM app/atalhos | instalação sem suporte |

## Verificação depois de cada cherry-pick

1. `npx.cmd --no-install tsc --noEmit` → 0 erros.
2. `npm.cmd test` → verde.
3. Uma sessão real de ~30 s: `/record`, atalho do app, `/stop`, e ver o `transcript.srt`.

Se o passo 3 falhar com atalho ignorado, quase sempre é o intent **Message
Content** desligado no portal do Discord.
