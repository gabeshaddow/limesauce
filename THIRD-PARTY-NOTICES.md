# Third-party notices

LimeSauce is built on other people's work. This file lists what the app runs, ships or downloads, with its
licence and where it comes from. It is kept in step with config/credits.json (the Credits window in the app) by
tests/credits-guard.test.cjs, which also fails when code wires in a program, package, model or font with no credit.

The full licence texts of the npm packages and fonts built into the screens, and of the libraries inside JASSUB, are in
THIRD-PARTY-LICENSES.txt, which ships next to this file. Every build of the screens makes it again.

What ships inside LimeSauce: its own code, the npm packages under "The app itself", the fonts under "Fonts", GSAP in
the HyperFrames templates, the YuNet face model, and the short Xport demo sounds you can play in Music (Xport Studio's
own recordings, from xportstudio.com). Everything else (outside programs, ComfyUI and its add-ons,
Python packages, all other model weights, Amika) is found on your PC or downloaded to it from its own page, under its own
licence, and LimeSauce runs it as a separate program. No GPL or AGPL program or code is copied into LimeSauce. JASSUB
asks for one small helper under the GPL-3.0, rvfc-polyfill by ThaUnknown. LimeSauce does not need it and builds its
screens without it.

Model licences are separate from LimeSauce's and can be stricter: some forbid commercial use, and some do not cover
every country. Check a model's licence before you use what it makes for money.

## Licences that limit use or sharing

- **GSAP** (GSAP Standard License (free, with terms: https://gsap.com/standard-license)): Not open source. Its own terms decide who may ship it and in what products.
- **AI Thumbnail Pro** (No licence published): No licence: by default nobody but the author may share or change it. LimeSauce only runs it from your PC; ask the author before shipping it.
- **InsightFace** (Code MIT; the face models it downloads are for non-commercial research only): Model weights are non-commercial research only.
- **MiniMax H3** (MiniMax H3 Community License): Community licence: does not cover use in the EU, the UK, South Korea or the US without MiniMax's permission. FreeVideo asks you to accept it first.
- **Qwen-Image 2.1** (Qwen Research License): Research licence: non-commercial use only.
- **SAM 3.1** (SAM License): Meta's own licence with limits on use (no military or weapons use among them); read it before sharing or selling.
- **Krea 2** (Krea 2 Community License): Community licence with its own limits on use; read it before selling what it makes.
- **Anima** (CircleStone Labs Non-Commercial License): Non-commercial and non-production use only.
- **ULTRA** (Civitai permissions set by the creator (no selling of images)): The creator does not allow selling what it makes.
- **h3 character swap pro (h3_character_swap_pro4500_1000)** (Not known): Origin and licence not verified.
- **YuE2** (CC-BY-NC-4.0 (weights)): Non-commercial only.
- **SheetSage2** (CC-BY-NC-4.0): Non-commercial only.
- **MMAudio** (Code MIT, weights CC-BY-NC-4.0): Weights are non-commercial only.
- **DFN5B CLIP ViT-H/14-384** (Apple Machine Learning Research Model License): Research licence: non-commercial scientific research only.
- **Amika (character, art, voice, Live2D model)** (MekaHime Amika Personal Use License 1.0): Personal use only, 18 and over, no redistribution.
- **Live2D Cubism Core** (Live2D Proprietary Software License): Proprietary: it may not be shipped inside LimeSauce, so it is downloaded from Live2D on your PC.

## MiniMax H3 (FreeVideo)

MiniMax H3 is licensed under the MiniMax H3 Community License Agreement, Copyright © 2026 MiniMax. All Rights Reserved.

- Full license: https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/LICENSE
- The license does not cover use in the European Union, the United Kingdom, South Korea or the United States.
  People there need permission from MiniMax first (see the model page).
- FreeVideo shows a summary of the license and asks you to accept it before the first start.
- The preview clips on Text to video and Character Swap H3 are MiniMax's own samples (assets/t2va.mp4 and
  assets/ref2va.mp4 from the model page, one pinned revision), cut to 6 seconds at 480p and labelled as theirs.

## Civitai models

Each Civitai model has its creator's license terms. LimeSauce shows them in plain words before every
download (Models > Get models) with a link to the full terms on Civitai, and Models > Look up licences finds the
terms of each file on your PC by its exact hash. The community models the app's own presets name are listed below.

## FFmpeg and the libraries inside it

LimeSauce starts FFmpeg as an outside program and only hands it a list of arguments. No FFmpeg code is
copied into LimeSauce. The FFmpeg version LimeSauce was tested with (ffmpeg 9.0.1) is made with
`--enable-gpl --enable-version3`, so that build as a whole is under the GPL version 3. Source: https://git.ffmpeg.org/ffmpeg.git
HandBrake is not run and none of its code is used; its window was a look reference only.

## Programs you can fetch with Get helpers

LimeSauce does not ship these. They are fetched from their makers' own release pages only when you press the button in
Get helpers, checked against a fixed SHA-256, kept in the app's data folder and run as outside programs. Remove takes them away.

- FFmpeg 9.0.1, essentials build by gyan.dev: GPL version 3. Its licence file is kept next to it. Source: https://git.ffmpeg.org/ffmpeg.git and https://github.com/GyanD/codexffmpeg/releases/tag/9.0.1
- yt-dlp 2026.12.12: yt-dlp is under the Unlicense; the Windows file holds other libraries and is under the GPL version 3 or later as a whole. Source and notices: https://github.com/yt-dlp/yt-dlp/tree/2026.12.12
- whisper.cpp 1.9.2 and the ggml copies of OpenAI's Whisper models: MIT.

whisper.cpp licence:

    MIT License

    Copyright (c) 2023-2026 The ggml authors

    Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
    documentation files (the "Software"), to deal in the Software without restriction, including without limitation the
    rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit
    persons to whom the Software is furnished to do so, subject to the following conditions:

    The above copyright notice and this permission notice shall be included in all copies or substantial portions of the
    Software.

    THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
    WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
    COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
    OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## The app itself

- **Electron** 45.6.1, by OpenJS Foundation and Electron contributors. Licence: MIT. https://github.com/electron/electron The desktop app window, and the Node.js that runs the app's own code.
- **Node.js**, by OpenJS Foundation and Node.js contributors. Licence: MIT. https://github.com/nodejs/node Runs the HyperFrames renderer and helper scripts as a separate program (npx, which comes with it, fetches the pinned HyperFrames when it is not cached).
- **React** 18.3.1, by Meta Platforms and contributors. Licence: MIT. https://github.com/facebook/react Every screen.
- **Vite** 6.4.4, by VoidZero and Vite contributors. Licence: MIT. https://github.com/vitejs/vite Builds the screens (with its React plugin).
- **electron-builder** 26.18.0, by electron-builder contributors. Licence: MIT. https://github.com/electron-userland/electron-builder Builds the Windows installer.
- **TypeScript** 5.9.3, by Microsoft. Licence: Apache-2.0. https://github.com/microsoft/TypeScript Checks the screens' code before every build.
- **Tailwind CSS** 4.3.3, by Tailwind Labs. Licence: MIT. https://github.com/tailwindlabs/tailwindcss Styling.
- **Radix UI** 1.8.3, by WorkOS. Licence: MIT. https://github.com/radix-ui/primitives Dialogs, menus, tooltips and other parts that work with the keyboard and screen readers.
- **TanStack Virtual** 3.14.19, by Tanner Linsley. Licence: MIT. https://github.com/TanStack/virtual Long lists and grids that stay fast (Library, Models).
- **Motion** 14.2.0, by Matt Perry. Licence: MIT. https://github.com/motiondivision/motion Screen animations.
- **Zustand** 5.0.15, by Paul Henschel and Poimandres. Licence: MIT. https://github.com/pmndrs/zustand Shared screen state (Editor, Lyrics).
- **three.js** 0.186.1, by mrdoob and three.js authors. Licence: MIT. https://github.com/mrdoob/three.js The 3D scene on the Welcome window.
- **clsx** 2.1.1, by Luke Edwards. Licence: MIT. https://github.com/lukeed/clsx Joins style names.
- **tailwind-merge** 3.7.3, by Dany Castillo. Licence: MIT. https://github.com/dcastil/tailwind-merge Joins style names without clashes.
- **class-variance-authority** 0.7.1, by Joe Bell. Licence: Apache-2.0. https://github.com/joe-bell/cva Button sizes and looks.
- **Lucide** 0.454.0, by Lucide contributors. Licence: ISC. https://github.com/lucide-icons/lucide Icons.
- **JASSUB** 2.5.21, by ThaUnknown. Licence: MIT for JASSUB; the libass, FreeType, HarfBuzz and FriBidi it carries keep their own licences (LGPL-2.1-or-later, FTL or GPL-2.0-or-later, MIT, ISC and others). https://github.com/ThaUnknown/jassub Shows styled captions over video in the Editor, with libass in the screen.
- **ws** 8.23.1, by Einar Otto Stangvik and contributors. Licence: MIT. https://github.com/websockets/ws Talks to ComfyUI while it works, for live progress.
- **Video Shrink** 1.1.1 (7a354d7), by KingMrock. Licence: MIT, Copyright (c) 2026 KingMrock. https://github.com/KingMrock/video-shrink File shrinker, size limits: how much of the limit to plan for, the picture sizes it steps through and the graphics card settings; the measuring script compares with its rules. A few numbers and settings are taken over; its licence text is scripts/licence-texts/video-shrink.txt.
- **GSAP** 3.14.2, by GreenSock (Webflow). Licence: GSAP Standard License (free, with terms: https://gsap.com/standard-license). https://gsap.com Animation inside the HyperFrames title cards; the file ships with LimeSauce.

## Fonts

- **Space Grotesk** Fontsource 5.3.1, by Florian Karsten. Licence: SIL OFL 1.1. https://github.com/floriankarsten/space-grotesk Titles and big numbers.
- **Geist and Geist Mono** Fontsource 5.3.1, by Vercel. Licence: SIL OFL 1.1. https://github.com/vercel/geist-font Body text and numbers.
- **Inter**, by Rasmus Andersson. Licence: SIL OFL 1.1. https://github.com/rsms/inter Text in HyperFrames title cards, and Inter Black for lyric videos; the files ship with LimeSauce.
- **Staatliches**, by Brian LaRossa and Erica Carras. Licence: SIL OFL 1.1. https://github.com/googlefonts/staatliches One of the lyric video fonts; the file ships with LimeSauce.
- **JetBrains Mono**, by JetBrains. Licence: SIL OFL 1.1. https://github.com/JetBrains/JetBrainsMono One of the lyric video fonts; the file ships with LimeSauce.
- **Plus Jakarta Sans** 2.071, by Gumpita Rahayu, Tokotype. Licence: SIL OFL 1.1. https://github.com/tokotype/PlusJakartaSans Default lyric video sans font (ExtraBold), also hooks and title cards; the file ships with LimeSauce.
- **Inter Tight** 3.004, by Rasmus Andersson. Licence: SIL OFL 1.1. https://github.com/googlefonts/inter-gf-tight Default lyric video serif-class font (ExtraBold); the file ships with LimeSauce.
- **Cormorant Garamond** 4.005, by Christian Thalmann, Catharsis Fonts. Licence: SIL OFL 1.1. https://github.com/CatharsisFonts/Cormorant One of the lyric video fonts (Light); the file ships with LimeSauce.
- **Urbanist** 1.330, by Corey Hu. Licence: SIL OFL 1.1. https://github.com/coreyhu/Urbanist One of the lyric video fonts (Light); the file ships with LimeSauce.
- **Google Fonts**, by Google and the font authors. Licence: SIL OFL 1.1 and Apache 2.0, per font. https://github.com/google/fonts Where the lyric and caption template fonts came from; each font is credited by name.
- **Montserrat**, by Julieta Ulanovsky and the Montserrat Project Authors. Licence: SIL OFL 1.1. https://github.com/JulietaUla/Montserrat Lyric video and clip caption templates; the file ships with LimeSauce.
- **Anton**, by Vernon Adams and the Anton Project Authors. Licence: SIL OFL 1.1. https://github.com/google/fonts/tree/main/ofl/anton Lyric video and clip caption templates; the file ships with LimeSauce.
- **Archivo Black**, by Omnibus-Type. Licence: SIL OFL 1.1. https://github.com/google/fonts/tree/main/ofl/archivoblack Lyric video and clip caption templates; the file ships with LimeSauce.
- **Bebas Neue**, by Ryoichi Tsunekawa, Dharma Type. Licence: SIL OFL 1.1. https://github.com/google/fonts/tree/main/ofl/bebasneue Lyric video and clip caption templates; the file ships with LimeSauce.
- **Poppins**, by Indian Type Foundry, Jonny Pinhorn and Ninad Kale. Licence: SIL OFL 1.1. https://github.com/google/fonts/tree/main/ofl/poppins Lyric video and clip caption templates; the file ships with LimeSauce.
- **Instrument Serif**, by The Instrument Serif Project Authors. Licence: SIL OFL 1.1. https://github.com/google/fonts/tree/main/ofl/instrumentserif Lyric video and clip caption templates; the file ships with LimeSauce.
- **DM Serif Display**, by Colophon Foundry, from Adobe Source Serif. Licence: SIL OFL 1.1. https://github.com/google/fonts/tree/main/ofl/dmserifdisplay Lyric video and clip caption templates; the file ships with LimeSauce.
- **Abril Fatface**, by TypeTogether. Licence: SIL OFL 1.1. https://github.com/google/fonts/tree/main/ofl/abrilfatface Lyric video and clip caption templates; the file ships with LimeSauce.
- **Shrikhand**, by Jonny Pinhorn. Licence: SIL OFL 1.1. https://github.com/google/fonts/tree/main/ofl/shrikhand Lyric video and clip caption templates; the file ships with LimeSauce.
- **Righteous**, by Astigmatic. Licence: SIL OFL 1.1. https://github.com/google/fonts/tree/main/ofl/righteous Lyric video and clip caption templates; the file ships with LimeSauce.
- **Monoton**, by Vernon Adams. Licence: SIL OFL 1.1. https://github.com/google/fonts/tree/main/ofl/monoton Lyric video and clip caption templates; the file ships with LimeSauce.
- **VT323**, by Peter Hull. Licence: SIL OFL 1.1. https://github.com/google/fonts/tree/main/ofl/vt323 Lyric video and clip caption templates; the file ships with LimeSauce.
- **Press Start 2P**, by CodeMan38. Licence: SIL OFL 1.1. https://github.com/google/fonts/tree/main/ofl/pressstart2p Lyric video and clip caption templates; the file ships with LimeSauce.
- **Reenie Beanie**, by James Grieshaber. Licence: SIL OFL 1.1. https://github.com/google/fonts/tree/main/ofl/reeniebeanie Lyric video and clip caption templates; the file ships with LimeSauce.
- **Gochi Hand**, by Huerta Tipografica. Licence: SIL OFL 1.1. https://github.com/google/fonts/tree/main/ofl/gochihand Lyric video and clip caption templates; the file ships with LimeSauce.
- **Rubik Mono One**, by Hubert and Fischer, Elena Albertoni and Cyreal. Licence: SIL OFL 1.1. https://github.com/google/fonts/tree/main/ofl/rubikmonoone Lyric video and clip caption templates; the file ships with LimeSauce.
- **Permanent Marker**, by Font Diner. Licence: Apache 2.0. https://github.com/google/fonts/tree/main/apache/permanentmarker Lyric video and clip caption templates; the file ships with LimeSauce.
- **Homemade Apple**, by Font Diner. Licence: Apache 2.0. https://github.com/google/fonts/tree/main/apache/homemadeapple Lyric video and clip caption templates; the file ships with LimeSauce.
- **Special Elite**, by Astigmatic. Licence: Apache 2.0. https://github.com/google/fonts/tree/main/apache/specialelite Lyric video and clip caption templates; the file ships with LimeSauce.

## FFmpeg and what is inside it

- **FFmpeg** 9.0.1, by The FFmpeg developers (Windows build, ffmpeg 9.0.1). Licence: GPL-3.0 for this build (made with --enable-gpl --enable-version3); run as an outside program, no code copied. https://ffmpeg.org Does the work in the File shrinker, GIF maker, Clipper, Editor export, lyric videos and captions, and makes every frame, poster and sound wave. Its own filters crop, turn, deinterlace (bwdif), remove noise (hqdn3d), sharpen (unsharp), find black bars (cropdetect) and even out loudness (loudnorm).
- **FFmpeg Windows build from Get helpers** 9.0.1, by The FFmpeg developers, built by Gyan Doshi (gyan.dev). Licence: GPL-3.0; run as an outside program, no code copied. https://github.com/GyanD/codexffmpeg/releases/tag/9.0.1 (inside FFmpeg) Opens, cuts and saves video and sound when this PC has no FFmpeg yet; fetched only when you press Get helpers.
- **x264**, by VideoLAN. Licence: GPL-2.0-or-later. https://code.videolan.org/videolan/x264 (inside FFmpeg) H.264 video in the File shrinker and exports.
- **x265**, by MulticoreWare. Licence: GPL-2.0-or-later. https://bitbucket.org/multicoreware/x265_git (inside FFmpeg) HEVC in the File shrinker, and kept 10-bit HDR.
- **SVT-AV1**, by Alliance for Open Media. Licence: BSD-3-Clause-Clear and the AOMedia Patent License 1.0. https://gitlab.com/AOMediaCodec/SVT-AV1 (inside FFmpeg) AV1 video in the File shrinker.
- **libaom**, by Alliance for Open Media. Licence: BSD-2-Clause and the AOMedia Patent License 1.0. https://aomedia.googlesource.com/aom (inside FFmpeg) AVIF pictures in the File shrinker.
- **dav1d**, by VideoLAN and the dav1d authors. Licence: BSD-2-Clause. https://code.videolan.org/videolan/dav1d (inside FFmpeg) Reads AV1 video, for example many downloaded YouTube files.
- **libvpx**, by The WebM Project. Licence: BSD-3-Clause. https://chromium.googlesource.com/webm/libvpx (inside FFmpeg) VP9 video for WebM in the File shrinker.
- **libwebp**, by The WebM Project. Licence: BSD-3-Clause. https://chromium.googlesource.com/webm/libwebp (inside FFmpeg) WebP pictures and animated WebP in the File shrinker and GIF maker.
- **Opus**, by Xiph.Org Foundation. Licence: BSD-3-Clause. https://opus-codec.org (inside FFmpeg) Opus sound in the File shrinker.
- **Vorbis**, by Xiph.Org Foundation. Licence: BSD-3-Clause. https://xiph.org/vorbis/ (inside FFmpeg) Ogg sound when a sound file is converted.
- **LAME**, by The LAME project. Licence: LGPL-2.0-or-later. https://lame.sourceforge.io (inside FFmpeg) MP3 sound in the File shrinker and Music.
- **zimg**, by sekrit-twc. Licence: WTFPL. https://github.com/sekrit-twc/zimg (inside FFmpeg) Maps HDR colours to normal (SDR) in the File shrinker, through FFmpeg's zscale filter.
- **libass**, by The libass developers. Licence: ISC. https://github.com/libass/libass (inside FFmpeg) Burns captions and lyric styles into the picture, through FFmpeg's subtitles and ass filters.
- **FreeType**, by The FreeType Project. Licence: FreeType License (FTL), or GPL-2.0-or-later. https://freetype.org (inside FFmpeg) Draws the letters for captions, titles and lyrics (drawtext and libass).
- **HarfBuzz**, by HarfBuzz contributors. Licence: MIT (Old MIT). https://github.com/harfbuzz/harfbuzz (inside FFmpeg) Puts letters in the right shape and order for captions and lyrics.
- **FriBidi**, by The GNU FriBidi project. Licence: LGPL-2.1-or-later. https://github.com/fribidi/fribidi (inside FFmpeg) Right-to-left text, such as Arabic or Hebrew, in captions.
- **Fontconfig**, by Keith Packard and Fontconfig contributors. Licence: MIT (HPND-style). https://gitlab.freedesktop.org/fontconfig/fontconfig (inside FFmpeg) Finds the font a caption asks for.

## Outside programs

- **yt-dlp** 2026.08.19, by yt-dlp contributors. Licence: Unlicense. https://github.com/yt-dlp/yt-dlp Downloader, link clips and YouTube look-ups; run as an outside program.
- **yt-dlp Windows program from Get helpers** 2026.12.12, by yt-dlp contributors, and the makers of the libraries packed in the file. Licence: GPL-3.0-or-later for the file as a whole; yt-dlp itself is Unlicense. https://github.com/yt-dlp/yt-dlp/blob/2026.12.12/THIRD_PARTY_LICENSES.txt (inside yt-dlp) Reads video links when this PC has no yt-dlp yet; fetched only when you press Get helpers, and run as an outside program.
- **gallery-dl** 1.32.22, by Mike Fährmann and contributors. Licence: GPL-2.0. https://github.com/mikf/gallery-dl Downloads pictures and galleries from links in the Downloader; run as an outside program.
- **auto-editor** 31.12.0, by WyattBlue. Licence: Unlicense. https://github.com/WyattBlue/auto-editor Finds the silent parts to cut in the Editor; run as an outside program.
- **HyperFrames** 0.8.170, by HeyGen. Licence: Apache-2.0. https://github.com/heygen-com/hyperframes Renders title cards, animated explainers and motion graphics; run as an outside program.
- **OpenShorts** 75a1559, by mutonby and contributors. Licence: MIT. https://github.com/mutonby/openshorts Clips from a link: picks the moments; runs as its own local server.
- **Ultralytics YOLOv8 (yolov8n)**, by Ultralytics. Licence: AGPL-3.0. https://github.com/ultralytics/ultralytics (inside OpenShorts) OpenShorts' own person finder for reframing.
- **youtube-pipeline** 298019a, by gustav0thethird. Licence: Unlicense. https://github.com/gustav0thethird/youtube-pipeline Character reels and captions files: its voice and listening tools; run as an outside program.
- **AI Thumbnail Pro** e8cec96, by ulnit. Licence: No licence published. https://github.com/ulnit/ai-thumbnail-pro Only its YouTube picture size is read, for the thumbnail in the song release recipe; LimeSauce draws the title text itself.
- **YouTube thumbnail generator with AIs** cbd618c, by Jordi Cor. Licence: MIT. https://github.com/jordicor/youtube_thumbnail_generator_with_AIs Thumbnail maker: its face scoring picks your best video frame and finds the face in a photo; runs on your PC, no paid service.
- **InsightFace**, by Jia Guo, Jiankang Deng and InsightFace contributors. Licence: Code MIT; the face models it downloads are for non-commercial research only. https://github.com/deepinsight/insightface (inside YouTube thumbnail generator with AIs) Finds and scores faces for the face thumbnail.
- **Scrapling** 7a68493, by Karim Shoair (D4Vinci). Licence: BSD-3-Clause. https://github.com/D4Vinci/Scrapling Page to text in Tools; run as an outside program.
- **Postiz**, by Gitroom. Licence: AGPL-3.0. https://github.com/gitroomhq/postiz-app Post sends to your own Postiz server, and only when you press the button.
- **Hermes Agent** a6a7059, by Nous Research. Licence: MIT. https://github.com/NousResearch/hermes-agent Runs the local language model server, scheduled jobs and the tools folder (ffmpeg, Python, Node) the app finds.
- **llama.cpp** build 11671, by Georgi Gerganov and ggml-org contributors. Licence: MIT. https://github.com/ggml-org/llama.cpp Runs the local language model (llama-server) for writing, chat and judging.
- **Ollama**, by Ollama and contributors. Licence: MIT. https://github.com/ollama/ollama Runs the chat model you picked; your own install, started only when you press Fix it for me.
- **Git**, by The Git contributors. Licence: GPL-2.0. https://git-scm.com Gets the new version when you press Update in a copy made with git. Your own Git, run as a separate program; it does not come with LimeSauce.
- **Obsidian**, by Dynalist Inc. Licence: Closed source, free to use under Obsidian's terms (a commercial licence has been optional since 2025). https://obsidian.md Notes reads your vault and can open it in Obsidian.
- **Xport Studio**, by Xport Studio. Licence: Their own terms. https://xportstudio.com The Music promo, the Welcome window and its demo sounds (their own recordings).

## ComfyUI and its add-ons

- **ComfyUI** v0.45.3 (71096d1); the setup window fetches v0.50.0, by Comfy Org and contributors. Licence: GPL-3.0. https://github.com/Comfy-Org/ComfyUI A separate program LimeSauce downloads from its GitHub page when you press the button, never included. Runs the local image, video, music and upscale models; LimeSauce talks to it over its local web address, no code copied.
- **ComfyUI-VideoHelperSuite** 4d907be, by Kosinkadink. Licence: GPL-3.0. https://github.com/Kosinkadink/ComfyUI-VideoHelperSuite Loads and saves video inside ComfyUI.
- **ComfyUI-KJNodes** d3cfe21, by Kijai. Licence: GPL-3.0. https://github.com/kijai/ComfyUI-KJNodes Colour match and the mask steps for character swap.
- **ComfyUI-segment-anything-2** 0c35fff, by Kijai. Licence: Apache-2.0. https://github.com/kijai/ComfyUI-segment-anything-2 Cuts out the person for character swap.
- **comfyui_controlnet_aux** 0cd2904, by Fannovel16. Licence: Apache-2.0. https://github.com/Fannovel16/comfyui_controlnet_aux Reads body pose and face for character swap (DWPose).
- **ComfyUI-Frame-Interpolation** 26545cc, by Fannovel16. Licence: MIT. https://github.com/Fannovel16/ComfyUI-Frame-Interpolation Smoother motion after an upscale (RIFE).
- **ComfyUI-SeedVR2_VideoUpscaler** 4490bd1, by numz. Licence: Apache-2.0. https://github.com/numz/ComfyUI-SeedVR2_VideoUpscaler Runs SeedVR2 for Upscale.
- **ComfyUI_FlashVSR** 153cf03, by smthemex. Licence: Apache-2.0. https://github.com/smthemex/ComfyUI_FlashVSR Runs FlashVSR+ for fast video upscale.
- **ComfyUI-MMAudio** 8eaeb72, by Kijai. Licence: MIT. https://github.com/kijai/ComfyUI-MMAudio Runs MMAudio for sound effects in Music.
- **SageAttention**, by thu-ml. Licence: Apache-2.0. https://github.com/thu-ml/SageAttention Speeds up ComfyUI when it is installed there.
- **FreeVideo** c524cbd, by FlashML-org. Licence: Apache-2.0. https://github.com/FlashML-org/FreeVideo Text to video with MiniMax H3 on this PC (Figgsfield > Text to video).

## Image and video models

- **MiniMax H3**, by MiniMax. Licence: MiniMax H3 Community License. https://huggingface.co/MiniMaxAI/MiniMax-H3 Text to video, picture to video, character swap and loops in Figgsfield, with its own Qwen3-VL 32B text encoder.
- **Wan 2.1 and Wan 2.2**, by Wan team, Alibaba. Licence: Apache-2.0. https://github.com/Wan-Video/Wan2.2 Picture to video, VACE edits and seamless loops, Animate (character swap) and its VAE.
- **LightX2V distilled Wan LoRAs**, by LightX2V team. Licence: Apache-2.0. https://huggingface.co/lightx2v/Wan2.1-I2V-14B-480P-StepDistill-CfgDistill-Lightx2v Makes Wan video in 4 steps instead of 20 or more.
- **InfiniteTalk**, by MeiGen-AI. Licence: Apache-2.0. https://github.com/MeiGen-AI/InfiniteTalk Talking characters: lips that follow the voice.
- **chinese-wav2vec2-base**, by TencentGameMate. Licence: MIT. https://huggingface.co/TencentGameMate/chinese-wav2vec2-base (inside InfiniteTalk) Reads the voice for InfiniteTalk.
- **UMT5-XXL**, by Google. Licence: Apache-2.0. https://huggingface.co/google/umt5-xxl Reads the prompt for Wan video.
- **CLIP ViT-H/14 (clip_vision_h)**, by LAION and OpenCLIP. Licence: MIT. https://huggingface.co/laion/CLIP-ViT-H-14-laion2B-s32B-b79K Reads the start picture for Wan picture to video.
- **Qwen-Image 2.1**, by Qwen team, Alibaba. Licence: Qwen Research License. https://huggingface.co/Qwen/Qwen-Image-2.1 Character sheets, changing a picture from words, the photo looks in Effects, and Qwen-Image presets in Figgsfield.
- **Qwen3-VL and Qwen3**, by Qwen team, Alibaba. Licence: Apache-2.0. https://huggingface.co/Qwen/Qwen3-VL-8B-Instruct Text encoders for Qwen-Image, Krea 2 and Anima, and the local picture reader for post ideas and shot tags.
- **Krea 2**, by Krea. Licence: Krea 2 Community License. https://huggingface.co/Comfy-Org/Krea-2 Krea 2 presets in Figgsfield, the scenes in the Thumbnail maker, and pictures from the chat.
- **Anima**, by CircleStone Labs. Licence: CircleStone Labs Non-Commercial License. https://huggingface.co/circlestone-labs/Anima Anime presets in Figgsfield.
- **Stable Diffusion 1.5**, by Runway and Stability AI. Licence: CreativeML OpenRAIL-M. https://huggingface.co/stable-diffusion-v1-5/stable-diffusion-v1-5 The base of the SD 1.5 models the chat and the Editor use.
- **SeedVR2**, by ByteDance Seed. Licence: Apache-2.0. https://github.com/ByteDance-Seed/SeedVR Best quality Upscale (3B and 7B).
- **FlashVSR+** weights 46b7952, by OpenImagingLab. Licence: Apache-2.0. https://github.com/OpenImagingLab/FlashVSR Fast video Upscale.
- **Real-ESRGAN** v0.1.0 and v0.2.5.0 weights, by Xintao Wang. Licence: BSD-3-Clause. https://github.com/xinntao/Real-ESRGAN Draft Upscale.
- **RIFE**, by hzwer (Zhewei Huang). Licence: MIT. https://github.com/hzwer/Practical-RIFE Adds in-between frames after an upscale.
- **SAM 2.1**, by Meta AI. Licence: Apache-2.0. https://github.com/facebookresearch/sam2 Finds the person to swap in character swap.
- **SAM 3.1**, by Meta AI. Licence: SAM License. https://huggingface.co/Comfy-Org/sam3 Cuts you out of a photo or video frame in the Thumbnail maker.
- **DWPose**, by IDEA Research. Licence: Apache-2.0. https://github.com/IDEA-Research/DWPose Reads body and face pose for character swap.
- **YOLOX**, by Megvii. Licence: Apache-2.0. https://github.com/Megvii-BaseDetection/YOLOX (inside DWPose) Finds the person before DWPose reads the pose.
- **LaMa**, by Samsung AI Center (advimman). Licence: Apache-2.0. https://github.com/advimman/lama Removes text and objects from pictures and video (big-lama); the model file comes from fashn-ai/LaMa on Hugging Face.

## Community models on Civitai

- **h3 character swap pro (h3_character_swap_pro4500_1000)**, by Not known: no Civitai or Hugging Face match for this exact file. Licence: Not known. https://civitai.com/search/models?query=h3%20character%20swap The character swap preset names this LoRA file.

## Music and sound

- **ACE-Step 1.5**, by ACE Studio and StepFun. Licence: MIT (code), Apache-2.0 (ComfyUI repack of the weights). https://github.com/ace-step/ACE-Step-1.5 Songs in Music, from the Comfy-Org repack of the turbo model.
- **YuE2**, by Multimodal Art Projection (m-a-p). Licence: CC-BY-NC-4.0 (weights). https://huggingface.co/m-a-p/YuE2-3B Music Generator songs and instrumentals.
- **YuE2 score tools (yue2-music)**, by yue2-music contributors. Licence: MIT. https://github.com/multimodal-art-projection/YuE (inside YuE2) Instrumental scores; four files are copied into scripts/yue2 with their MIT licence.
- **SheetSage2**, by Multimodal Art Projection (m-a-p). Licence: CC-BY-NC-4.0. https://huggingface.co/m-a-p/SheetSage2 Turns a song into a score for covers in the Music Generator.
- **MMAudio**, by Ho Kei Cheng and team, Sony AI and UIUC. Licence: Code MIT, weights CC-BY-NC-4.0. https://github.com/hkchengrex/MMAudio Sound effects in Music, from Kijai's fp16 weights.
- **BigVGAN v2**, by NVIDIA. Licence: MIT. https://huggingface.co/nvidia/bigvgan_v2_44khz_128band_512x (inside MMAudio) Turns MMAudio's output into 44 kHz sound (MMAudio's 44k mode loads it).
- **DFN5B CLIP ViT-H/14-384**, by Apple. Licence: Apple Machine Learning Research Model License. https://huggingface.co/apple/DFN5B-CLIP-ViT-H-14-384 (inside MMAudio) Reads the sound effect prompt for MMAudio.
- **Synchformer**, by Vladimir Iashin and co-authors. Licence: MIT. https://github.com/v-iashin/Synchformer (inside MMAudio) Part of MMAudio's model files.
- **librosa** 0.11.0, by librosa development team. Licence: ISC. https://github.com/librosa/librosa Beats, loudness and sections for lyric videos, the Editor and style checks.

## Speech, faces and the Python tools

- **faster-whisper** 1.2.1, by SYSTRAN. Licence: MIT. https://github.com/SYSTRAN/faster-whisper Words with times for captions, the Clipper, lyric videos and the script library.
- **CTranslate2** 4.8.3, by OpenNMT. Licence: MIT. https://github.com/OpenNMT/CTranslate2 (inside faster-whisper) Runs the Whisper model fast.
- **Whisper large-v3-turbo and small**, by OpenAI (CTranslate2 copies by Mobius Labs and SYSTRAN). Licence: MIT. https://huggingface.co/openai/whisper-large-v3-turbo (inside faster-whisper) The speech model behind every caption.
- **WhisperX** 3.8.6, by Max Bain. Licence: BSD-2-Clause. https://github.com/m-bain/whisperX Lines each word up exactly with the sound (the default caption engine).
- **wav2vec 2.0**, by Meta AI (fairseq), loaded through torchaudio; other languages use community wav2vec2 models from Hugging Face. Licence: MIT (English model); each community model has its own licence. https://github.com/facebookresearch/fairseq/tree/main/examples/wav2vec (inside WhisperX) The word aligner inside WhisperX.
- **stable-ts** 2.19.1, by jianfch. Licence: MIT. https://github.com/jianfch/stable-ts Steadier word times when you pick that caption engine.
- **whisper.cpp** 1.9.2, by Georgi Gerganov and the ggml authors. Licence: MIT. https://github.com/ggml-org/whisper.cpp Writes down words with their times for captions, Clips, lyric videos and scripts when this PC has no other speech engine; fetched only when you press Get helpers, and run as an outside program.
- **Whisper base and large-v3-turbo (ggml files)** 5359861, by OpenAI (ggml copies by Georgi Gerganov). Licence: MIT. https://huggingface.co/ggerganov/whisper.cpp (inside whisper.cpp) The Small and Better speech models in Get helpers.
- **Kokoro-82M**, by hexgrad. Licence: Apache-2.0. https://huggingface.co/hexgrad/Kokoro-82M The free local voice for Character reels.
- **kokoro-onnx** 0.4.7, by thewh1teagle. Licence: MIT. https://github.com/thewh1teagle/kokoro-onnx (inside Kokoro-82M) Runs Kokoro on the CPU.
- **YuNet face detector** 2023mar, by Shiqi Yu and OpenCV Zoo. Licence: MIT. https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet Finds faces, so clips follow the person talking; the model file ships with LimeSauce and runs in its own small engine. Licence text: assets/face-finder/LICENSE.txt.
- **WeSpeaker ResNet34-LM**, by WeNet community (WeSpeaker), VoxCeleb model. Licence: Code Apache-2.0, VoxCeleb model CC-BY-4.0. https://github.com/wenet-e2e/wespeaker Tells two speakers apart in podcast clips.
- **OpenCV** 4.14, by OpenCV team. Licence: Apache-2.0. https://github.com/opencv/opencv Frames, faces, motion across a loop seam and the LaMa masks.
- **ONNX Runtime** 1.31.0, by Microsoft. Licence: MIT. https://github.com/microsoft/onnxruntime Runs the speaker and voice models on the CPU.
- **PyTorch and torchaudio** 2.8.0, by PyTorch Foundation. Licence: BSD-3-Clause. https://github.com/pytorch/pytorch Runs LaMa, WhisperX and the other Python models.
- **NumPy** 2.4.6, by NumPy developers. Licence: BSD-3-Clause. https://github.com/numpy/numpy Number work in every Python helper.
- **scikit-learn** 1.9.1, by scikit-learn developers. Licence: BSD-3-Clause. https://github.com/scikit-learn/scikit-learn Groups voices into speakers.
- **Pillow** 13.0.0, by Jeffrey A. Clark and contributors. Licence: MIT-CMU. https://github.com/python-pillow/Pillow Thumbnails, character sheets and caption font sizes.
- **GEPA** 0.1.4, by Lakshya A Agrawal and GEPA contributors. Licence: MIT. https://github.com/gepa-ai/gepa Improves prompts by testing them (Prompt library), judged by the local model.
- **Qwen3.5-4B**, by Qwen team, Alibaba. Licence: Apache-2.0. https://huggingface.co/Qwen/Qwen3.5-4B The backup language model on the CPU while the graphics card is busy. The main local model is whichever one Hermes loads.

## Amika

- **Amika (character, art, voice, Live2D model)** a3934e5, by MekaHime Inc. (MekaHime.AI). Licence: MekaHime Amika Personal Use License 1.0. https://huggingface.co/MekaHime/MekaHime_Amika Amika on Home, downloaded to your PC only after you accept her licence.
- **pixi-live2d-display** 0.4.0, by Guan (guansss). Licence: MIT. https://github.com/guansss/pixi-live2d-display Plays her Live2D model; downloaded with her.
- **PixiJS** 6.5.8, by PixiJS team. Licence: MIT. https://github.com/pixijs/pixijs Draws her stage; downloaded with her.
- **Live2D Cubism Core**, by Live2D Inc. Licence: Live2D Proprietary Software License. https://www.live2d.com/en/sdk/license/ Runs her model; downloaded from Live2D.

## Services

- **Civitai**, by Civitai. Licence: Each model has its creator's terms, shown before every download. https://civitai.com Models > Get models, previews and licence look-ups.
- **Hugging Face**, by Hugging Face. Licence: Each model has its own licence. https://huggingface.co Model downloads, Amika's files and licence look-ups.
- **Pexels**, by Pexels and its creators. Licence: Pexels License. https://www.pexels.com/license/ Free B-roll; each kept clip is credited in SOURCES.md.
- **Pixabay**, by Pixabay and its creators. Licence: Pixabay Content License. https://pixabay.com/service/license-summary/ Free B-roll; each kept clip is credited in SOURCES.md.
- **YouTube Data API and YouTube Analytics API**, by Google. Licence: YouTube API Services Terms of Service. https://developers.google.com/youtube/terms/api-services-terms-of-service Your channel numbers in Accounts and YouTube, with your own key.

## Ideas and look references (no code or media used)

- OpenAmika, by MekaHime Inc. (Inspired by, no code used): Showed how to play Amika's model.
- free-b-roll, by Matt Penny (ContentAgent) (Inspired by, no code used): The idea for B-roll in Create.
- open-higgsfield, by wide-trace (Inspired by, no code used): The Figgsfield page started from it and was rewritten from scratch on 2026-12-27; no code of it is included.
- shadcn/ui, by shadcn (Inspired by, no code used): Button sizes and focus ring ideas.
- Magic UI, by Magic UI (Inspired by, no code used): Shine, border beam and the card spotlight idea, written again in plain CSS.
- Aceternity UI, by Manu Arora (Inspired by, no code used): Card spotlight that follows the pointer.
- Animata, by Animata (Inspired by, no code used): Shining button idea.
- Kokonut UI, by Kokonut UI (Inspired by, no code used): Card ideas.
- 21st.dev, by 21st.dev (Inspired by, no code used): Component ideas, such as the widget grid.
- tweakcn, by tweakcn (Inspired by, no code used): Its theme variable names, so its themes drop in.
- impeccable, by Paul Bakaus (Inspired by, no code used): Motion timing and design rules.
- scroll-craft, by Nate Herk (Inspired by, no code used): Depth and motion ideas.
- Open Design, by nexu-io (Inspired by, no code used): Design token ideas.
- Realtime Colors, by Juxtopposed (Inspired by, no code used): Colour contrast checks.
- Fontshare, by Indian Type Foundry (Inspired by, no code used): Where the title font was picked.
- Flowstage, by Flowstage (Inspired by, no code used): Ideas for the caption options, such as glow, echo, stretch and flicker. The effect maths is LimeSauce's own.
- CapCut, by ByteDance (Look and feel reference, no code or media used): The Editor's feel.
- Opus Clip, by Opus (Look and feel reference, no code or media used): The Clipper's grid and scores.
- Higgsfield, by Higgsfield AI (Look and feel reference, no code or media used): The look of the Figgsfield page. LimeSauce does not use Higgsfield's service.
- Maestro, by Maestro, built on WanGP by DeepBeepMeep (Look and feel reference, no code or media used): The studio look.
- HandBrake, by The HandBrake Team (Look and feel reference, no code or media used): The File shrinker's window. FFmpeg does the work.
- Linear, by Linear (Look and feel reference, no code or media used): Calm lists and keyboard first screens.
- Raycast, by Raycast (Look and feel reference, no code or media used): The Ctrl K command palette.
