<img src="brand/banner/readme-banner.png" alt="LimeSauce">

# LimeSauce

A free creative studio that runs on your own Windows PC. Make pictures, videos, songs, lyric videos and short clips, and
look up what works on YouTube, all in one app. No account and no paid tier.

**Windows only for now.** Nobody has tried it on a Mac or on Linux, and some parts only work on Windows. If you want to
help with that, open an issue.

> **Adults only (18+).** Example pictures of models come from Civitai and can show nudity and sex, and LimeSauce does not
> filter what you make. To hide those pictures, open Settings, then Model previews, and pick Safe only.

**Licence:** free for noncommercial use. The source is here to read and change, but this is not open source.

## What you need

| | |
|---|---|
| Windows | Windows 10 or 11, 64-bit, kept up to date. LimeSauce unpacks ComfyUI with a tool that old versions of Windows do not have, and tells you when yours is too old. |
| Memory | LimeSauce sets no minimum. 16 GB is comfortable for pictures, and 32 GB helps with video. |
| Disk space | About 1 GB for LimeSauce itself. The picture engine, ComfyUI, needs up to 10 GB while it installs, and the smallest first model is 2 GB. Video models are much bigger. LimeSauce checks for room before it downloads. |
| Graphics card | Not needed for clips, the editor, lyric videos and the tools. For pictures and video, see below. |

What a graphics card can do:

| Your card | What to expect |
|---|---|
| NVIDIA, 24 GB or more | Pictures, video and music |
| NVIDIA, 12 GB or more | Pictures and short videos. Long or high resolution video may be slow |
| NVIDIA, 8 GB or more | Pictures. Video is slow or may not fit |
| NVIDIA, less than 8 GB | Pictures may be slow. Video does not fit |
| AMD Radeon RX 7000 or 9000, Intel Arc | Pictures. Some video and song tools need an NVIDIA card. These two are not tested yet |
| No card it can use | Small pictures, a few minutes each. No video or songs |

## Get it running

There is no installer to download. You run LimeSauce from this code, and it takes four commands.

1. Install [Node.js](https://nodejs.org), version 22.18 or newer. It is tested with version 24.
2. Get the code: press the green **Code** button on this page, then **Download ZIP**, and unpack it. If you use Git, clone
   it instead.
3. Open the unpacked folder, the one with `package.json` in it. Click the address bar, type `powershell` and press Enter.
4. Run these one after the other:

```powershell
npm.cmd install
npm.cmd --prefix renderer2 install
npm.cmd run build:ui
npm.cmd start
```

The first start downloads Electron, the window LimeSauce runs in, so it takes longer. After that, `npm.cmd start` is all you
need.

To update later, see [Getting a new version](#getting-a-new-version).

## First steps

1. The setup window opens by itself. It has one button for each thing you may want. Skip what you do not need. You can open
   it again later from Settings.
2. Press the button for the free helpers. Clips, the editor and lyric videos work after that.
3. For pictures, press the button for ComfyUI, then the one for a first model.
4. Open Create, pick what you want to make, and type what you want to see.

| Helper | What it is for |
|---|---|
| ffmpeg | Opens, cuts and saves video and sound |
| yt-dlp | Works from a video link |
| Word listener | Hears the words, for captions and lyrics |
| ComfyUI and a model | Makes pictures and video. ComfyUI is a free GPL-3.0 program. LimeSauce downloads it from [its own GitHub page](https://github.com/Comfy-Org/ComfyUI/releases) and does not include it |
| Node.js | Only for the motion graphics page. Get it from [nodejs.org](https://nodejs.org) |

Some tools use other programs on your PC and say so on their page when one is missing.

## One memory for your AIs

If you keep notes in [Obsidian](https://obsidian.md), or in any folder of Markdown files, open Notes, then Connect AIs.
Claude, ChatGPT, Gemini, the models on your PC and other apps that support MCP can share one memory there. You choose for
each one whether it is off, may read, or may read and save, and which folders it sees.

- Online AIs and other apps start switched off. What an online AI reads is sent to the company that runs it.
- No AI can change or delete your notes. What it saves becomes a new note in a folder of its own, and you can undo it.
- Other apps reach your notes only while LimeSauce is open.
- Some of these need your own key or sign-in, and their makers may charge you.

## Getting a new version

Press **Update** in the top bar (from 0.3.3 on, Windows). LimeSauce closes, updates in a small window and opens again. No
button there? Then you have the latest one, or an older LimeSauce. To update by hand, close it, open a terminal in its folder and run:

```powershell
git pull
npm.cmd install
npm.cmd --prefix renderer2 install
npm.cmd run build:ui
npm.cmd start
```

Did you download a ZIP instead? Download the new one, unpack it and run the last four commands there. Your work and settings
are kept [somewhere else](#where-your-files-are), so they stay. Something does not work? Press Report a problem in Settings, then About.

## Where your files are

- Settings, projects and jobs: `%APPDATA%\CommandCenter`
- Browser data of the app window: `%APPDATA%\LimeSauce`
- Pictures and videos from Create: the `output` folder inside ComfyUI. If LimeSauce installed ComfyUI for you, that is
  `%APPDATA%\CommandCenter\ComfyUI\ComfyUI\output`
- Clips, edits, GIFs and smaller copies: `LimeSauce` in your Videos folder

Paste one of the first two into the address bar of a Windows folder to open it. Settings, then Folders, shows the other
places and lets you change them. Updating or removing LimeSauce leaves all of them alone.

**Before you delete anything to start over:** the first folder can hold your pictures, videos, models and projects. Copy
what you want to keep to another place first, above all the `output` folder. Then close LimeSauce and delete the first two.

## Something is wrong

Open an issue on the [Issues page](../../issues). Say what you did, what you saw and which version you have. Please look
through pictures and logs before you add them, and take out names, folders, addresses and keys.

## For developers

| Command | What it does |
|---|---|
| `npm test` | Tests the app. Tests that need ffmpeg or Python are skipped when it is not there |
| `npm --prefix renderer2 test` | Tests the screens |
| `npm run dist` | Builds a Windows installer into `dist/`, if you want one. It never uploads anything |

The list of files that go into the installer is in `electron-builder.yml`.

To try LimeSauce like a new PC, run `npm.cmd start -- --fresh=C:\some\folder`. It starts a second, empty copy that keeps
everything in that folder and does not look for programs you already have. Your normal copy is not touched. Local chat in
that copy needs a second Ollama, started with `OLLAMA_HOST=127.0.0.1:11534`.

## Xport Studio

LimeSauce is made by the creator of Xport Studio, a paid audio app. LimeSauce works fully without it. Links to
xportstudio.com carry campaign tags. View and click counts stay on your PC and are never sent anywhere.

## Licence and credits

LimeSauce uses the PolyForm Noncommercial License 1.0.0, in [LICENSE.md](LICENSE.md): free for noncommercial use, source
available, not open source. Parts made by other people keep their own licences. They are listed in
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) and in Settings, under Credits.
