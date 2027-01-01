# What is new in LimeSauce

## 0.3.3 (January 2027)

- **Update with one click:** the top bar says "You're on the latest update", or shows an Update button. LimeSauce closes,
  updates in a small window and opens again. If a step fails, the old version is put back. Windows only so far. Coming from
  0.3.2 or older, update by hand one last time.
- **Your AI keys are locked:** keys for Claude, ChatGPT and Gemini were saved as plain text. They are now locked with the
  protection of Windows, and the plain file is deleted.
- **Remove text** on pictures did not work for anyone. It does now, and its model is one download inside the app.
- **Jobs** that were cut off go on by themselves after every restart, unless they got stuck at the same place 3 times.
- **Less clutter on your disk:** old working files and very old finished jobs are cleaned up. Your pictures and videos stay.
- **MiniMax H3** no longer loads two speed add-ons at once when you pick the 4 step one.
- **Smaller fixes:** the look for a new version is tried again when it failed, and some chat models no longer show a size
  that is too big.

## 0.3.2 (January 2027)

- **No empty cards:** a project with nothing made yet shows an example picture for its kind, marked Example. A person without
  a photo shows their initials.

## 0.3.1 (January 2027)

**If you have 0.3.0, please update.** It fixes ways to lose work.

- **Connect AIs:** a new page in Notes. Claude, ChatGPT, Gemini, the models on your PC and other apps can share one memory,
  with a switch and a folder list for each, a history and undo. Online AIs start off. Not every app has been tried yet.
- **Gemini and ChatGPT** can answer in the chat with your own key.
- **Your work is safer:** a damaged or busy file no longer empties your projects or your history. LimeSauce keeps the last
  good copy, and never saves over a file it could not read.
- **The README was wrong** about starting over. The app's data folder can hold the pictures and videos you made, so copy
  them first. Settings, then Folders, now shows where they are.
- **Smaller graphics cards:** draft previews, character sheets, new takes in the Editor and Easy video no longer wait for
  ever on cards with less than 24 GB. They can still be slow there, and a model can still be too big for a card.
- **Connect AIs:** a memory that may come from a folder you kept from an AI is not shown to it until you share it. An AI
  with only some folders gets no prompts or job errors. A save can always be undone, even after a lot of other lines.
- **Captions and titles** work with a model on your PC again when there is no notes folder.
- **Names such as José or Иван** in a Windows user folder no longer confuse the check for ComfyUI. Lyric videos work in a
  user folder with a space in its name.
- **Remove text and captions** never replace an earlier result, and a caption save that fails puts your clip back.
- **Model downloads** go on where they stopped when the connection drops. Older model files that can carry a program are
  only downloaded when Civitai's scans found nothing.
- **Report a problem:** in Settings, then About. The top bar says when a new version is out.

## 0.3.0 (December 2026)

The first public version.

- **Create:** pictures, video, songs and lyric videos, made on your own PC.
- **Prompt builder:** press Build in Figgsfield, click the pictures you like and get a finished prompt. More than 500
  looks to choose from.
- **Clips and editor:** turn a long video into short clips with captions, and cut, reframe and caption your own videos.
- **ComfyUI in one press:** LimeSauce downloads the right build for your graphics card, checks it, unpacks it and tries it
  out. Remove deletes only what LimeSauce installed.
- **Setup window:** the free helpers, a first model, a chat model and your accounts in one place. Skip what you do not want.
- **Projects and People:** keep what you make together, and keep one card for each singer, client or channel.
- **Prompt library:** pick a prompt, fill in the blanks and go.
- **YouTube research:** see what works in your corner of YouTube and get ideas from it.
- **Home:** move and resize the boxes by hand.
- **Is it working?** One page that checks everything, with one Fix it for me button.

Good to know:

- Windows only for now. Nobody has tried it on a Mac or on Linux.
- There is no installer. You run LimeSauce from the code, and the README says how.
- The ComfyUI builds for older NVIDIA, AMD and Intel cards have not been tested on a real card.
- Example pictures of models can show nudity and sex. Settings, then Model previews, then Safe only hides them.
