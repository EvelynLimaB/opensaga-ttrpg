# OpenSaga

**A session recorder for tabletop RPG on Discord.** It joins your voice channel,
records the session, streams **live captions**, and writes a **character-labeled
transcript** — then turns it into a **campaign recap**: scenes in order, NPCs,
what each character did, and what is still uncertain.

Built for the table, not the meeting room. Two people matter here: the GM, who
needs a record of what happened, and the player who misses a line because the
table talked over each other.

> **Status: 1.0.0, early.** A fork of
> [OpenRecapper](https://github.com/The-Yak-Collective/openrecapper) (MIT),
> reshaped for TTRPG. Recorder, character labeling, campaign recap and the
> local-STT switch are in place; the meeting-only features are gone.
> **Not yet verified against a real whisper server** — the local transcription
> path is covered by unit tests only. See [`CREDITS.md`](CREDITS.md).

---

## Why it exists

A three-hour session is a lot of audio and very little memory. The usual outcomes
are: nobody remembers the NPC's name, the player who stepped out misses a plot
point, and the GM re-explains the same scene next week.

OpenSaga keeps three artifacts, in this order of usefulness:

1. **Live captions** — a text channel updates while people talk.
2. **Transcript** — every utterance attributed to the character who was speaking
   when the line *started*, from a timestamped timeline of switches.
3. **Recap** — a written session record: scenes, NPCs, character highlights,
   open questions.

## Accessibility

This is a design goal, not a footnote:

- **Captions are a first-class channel**, not a transcript dump at the end. Someone
  who is hard of hearing can follow the table in real time, on a second screen or
  phone.
- **Attribution is per utterance**, so the transcript reads like a script
  (`Kasane: …` / `DM: …` / `NPC: …`) instead of a wall of anonymous text.
- **The recap names what is uncertain.** Misheard names, ambiguous pronouns and
  scenes that happened in parallel are flagged instead of silently smoothed over.
- **Recordings stay local.** No cloud upload, no third-party archive.

Planned: clickable timestamps in the recap, and a per-character "what did I miss"
view.

## How it works

1. The bot joins the voice channel and subscribes to each speaker's audio.
2. Audio is streamed to Deepgram for **live** transcription, posted to Discord.
3. On `/stop`, per-user tracks are mixed and sent for **batch** transcription with
   diarization.
4. The final transcript labels each utterance with the character active at its
   start, using a timeline fed by the GM app or the live panel.
5. Optionally, a recap provider turns the transcript into a campaign recap —
   your own relay, or any OpenAI-compatible endpoint (Ollama and LM Studio run
   locally for free; Groq, Gemini, OpenRouter and OpenAI are online).

The GM app talks to the bot by POSTing **HMAC-signed** commands to a webhook in a
private channel — no gateway round-trip, nothing listening for inbound
connections.

## The GM app

A small Electron tray app. `/pair` in the server gives you a one-time code; paste
it into the app and it provisions the control channel and the shared secret.

| Hotkey | Action |
|---|---|
| `Ctrl+Alt+0` | switch to the DM / Narrator |
| `Ctrl+Alt+1` … `Ctrl+Alt+9` | switch to character slot 1–9 |
| `Ctrl+Alt+N` | new NPC |
| `Ctrl+Alt+R` | resend the last failed command |

The webhook is **one-way**: the app can show that a command was *sent*, never that
it was *applied*.

## Commands

| Command | What it does |
|---|---|
| `/record channel: name:` | start recording a voice channel |
| `/stop channel:` | stop, transcribe, post results |
| `/status` | show active sessions |
| `/pair` | one-time code for the GM app; provisions the control channel |
| `/dm` | choose the DM/Narrator for this server |
| `/record-access` | grant `/record` to non-admins |
| `/set-summary-channel` | where session results are posted |
| `/recap [instrução]` | regenerate the campaign recap of the latest session |

Inherited and optional: `/schedule` (standing weekly session) and
`/test-schedule`.

## Advanced: campaign recap via OpenCode

The bot can generate the recap itself (`RECAP_PROVIDER`), but if you already use
[OpenCode](https://opencode.ai) you can let it write the ata instead — normally
better structure and no provider key in the bot. This path runs **on the host**,
next to the container, and is not installed by `setup.ps1`.

Requirements: `opencode` in `PATH`, authenticated for the Windows user that runs
the watcher. Nothing else.

```powershell
# one session: newest with a transcript and no recap.md yet
powershell -File tools\recap-opencode.ps1

# also post it to #transcrição (uses DISCORD_TOKEN from C:\OpenSaga\.env)
powershell -File tools\recap-opencode.ps1 -Post

# automatic: watch for new sessions and post
powershell -File tools\install-recap-task.ps1    # registers it at logon
```

`tools/recap-prompt.md` is the output contract. The script forces the campaign
name from `metadata.json`, numbers the scenes and refuses to post a document
missing required sections.

Model matters more than usual here. Measured on one real 1h session (132 KB SRT,
13 entities):

| Model | Time | Ata | Entities found | Cost |
|---|---:|---:|---:|---:|
| `opencode/hy4-flash-free` | 164 s | 15.5k | 8/13 | free |
| `opencode/deepseek-v4.1-flash-free` | 259 s | 16.1k | 8/13 | free |
| `opencode-go/gemini-4-argon` | 69 s | 14.2k | 9/13 | ~0.41 |
| `opencode-go/gpt-6-luna` | 19 s | 8.4k | 7/13 | paid |

The gemini row is a warning, not a win: its ninth "entity" was an NPC that does
not exist in the transcript. A recap that invents a character is worse than a
shorter one, so the default is `hy4-flash-free`.

## What you need

- A **Discord application + bot token** (free).
- Speech-to-text: either a **Deepgram** account (usage-billed, the default) **or**
  a local OpenAI-compatible Whisper server (free). See the STT recipes in
  [`SETUP.md`](SETUP.md).
- **Podman** on Windows (the assisted installer), or any host that runs Node.js 22.

## Install

- **Not technical, on Windows:** follow [`SETUP.md`](SETUP.md) — one download page,
  one script, no terminal knowledge assumed. It is in Portuguese.
- **Technical:** [`DISCORD_SETUP.md`](DISCORD_SETUP.md) for the Discord app, then:

  ```bash
  git clone https://github.com/EvelynLimaB/opensaga-ttrpg.git
  cd opensaga-ttrpg
  npm install
  cp .env.example .env    # Windows: Copy-Item .env.example .env
  npm run register
  npm run dev
  ```

  Required env: `DISCORD_TOKEN`, `DISCORD_CLIENT_ID`. `DEEPGRAM_API_KEY` is
  also required when a Deepgram STT provider is enabled (the default); with
  `STT_LIVE_PROVIDER=off` and `STT_BATCH_PROVIDER=local` no Deepgram key is
  needed.

## Permissions

Base integer `3263488`: View Channel, Send Messages, Read Message History, Attach
Files, Embed Links, Connect, Speak.

For `/pair` to provision the control channel and its webhook, add **Manage
Channels** + **Manage Webhooks** + **Manage Messages** — integer `540142608`. Whoever runs `/pair` also
needs **Manage Server**.

## Releases

- **Bot image** — `opensaga-image.tar`, loaded with `podman load -i`.
- **Setup bundle** — `opensaga-setup.zip` (`setup.ps1` + `.env.example`).
- **GM app** — `OpenSaga-GM-Setup-<version>.exe`.

## Contributing

The inherited code still carries meeting-shaped decisions: corporate recap prompts
and cron scheduling. Cleaning that up is incremental.
If you touch an area that still serves both use cases, say in the PR which one you
are serving. See [`CREDITS.md`](CREDITS.md) for attribution.

## License

MIT — see [`LICENSE`](LICENSE). Original copyright (c) 2026 The Yak Collective,
preserved as the license requires.
