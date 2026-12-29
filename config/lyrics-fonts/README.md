# Lyric video fonts

Every font file in this folder is free to share: each is under the SIL Open Font License 1.1 or the Apache License 2.0, and its licence text sits next to it (`<Name>-OFL.txt` or `<Name>-Apache.txt`). `fonts.json` lists each file with its licence, its official source and the commit it came from; `tests/font-licences.test.cjs` fails if a font file ships without a known free licence and its licence text.

| File | Family inside the file | Licence | Source | Used for |
|---|---|---|---|---|
| PlusJakartaSans-ExtraBold.ttf | Plus Jakarta Sans ExtraBold | OFL 1.1 | github.com/tokotype/PlusJakartaSans (fonts/ttf) | Lyric videos |
| InterTight-ExtraBold.ttf | Inter Tight ExtraBold | OFL 1.1 | github.com/googlefonts/inter-gf-tight (fonts/ttf) | Lyric videos |
| CormorantGaramond-Light.ttf | Cormorant Garamond Light | OFL 1.1 | github.com/CatharsisFonts/Cormorant (fonts/ttf) | Lyric videos |
| Urbanist-Light.ttf | Urbanist Light | OFL 1.1 | github.com/coreyhu/Urbanist (fonts/ttf) | Lyric videos |
| Inter-Black.ttf | Inter Black | OFL 1.1 | github.com/rsms/inter release 4.1 (extras/ttf) | Lyric videos |
| Staatliches-Regular.ttf | Staatliches | OFL 1.1 | github.com/googlefonts/staatliches | Lyric videos |
| JetBrainsMonoNL-Regular.ttf | JetBrains Mono NL | OFL 1.1 | github.com/JetBrains/JetBrainsMono | Lyric videos |
| Montserrat-ExtraBold.ttf | Montserrat ExtraBold | OFL 1.1 | github.com/JulietaUla/Montserrat | Lyric and caption templates |
| Anton-Regular.ttf | Anton | OFL 1.1 | github.com/google/fonts/tree/main/ofl/anton | Lyric and caption templates |
| ArchivoBlack-Regular.ttf | Archivo Black | OFL 1.1 | github.com/google/fonts/tree/main/ofl/archivoblack | Lyric and caption templates |
| BebasNeue-Regular.ttf | Bebas Neue | OFL 1.1 | github.com/google/fonts/tree/main/ofl/bebasneue | Lyric and caption templates |
| Poppins-ExtraBold.ttf | Poppins ExtraBold | OFL 1.1 | github.com/google/fonts/tree/main/ofl/poppins | Lyric and caption templates |
| Poppins-SemiBold.ttf | Poppins SemiBold | OFL 1.1 | github.com/google/fonts/tree/main/ofl/poppins | Lyric and caption templates |
| InstrumentSerif-Italic.ttf | Instrument Serif | OFL 1.1 | github.com/google/fonts/tree/main/ofl/instrumentserif | Lyric and caption templates |
| InstrumentSerif-Regular.ttf | Instrument Serif | OFL 1.1 | github.com/google/fonts/tree/main/ofl/instrumentserif | Lyric and caption templates |
| DMSerifDisplay-Italic.ttf | DM Serif Display | OFL 1.1 | github.com/google/fonts/tree/main/ofl/dmserifdisplay | Lyric and caption templates |
| AbrilFatface-Regular.ttf | Abril Fatface | OFL 1.1 | github.com/google/fonts/tree/main/ofl/abrilfatface | Lyric and caption templates |
| Shrikhand-Regular.ttf | Shrikhand | OFL 1.1 | github.com/google/fonts/tree/main/ofl/shrikhand | Lyric and caption templates |
| Righteous-Regular.ttf | Righteous | OFL 1.1 | github.com/google/fonts/tree/main/ofl/righteous | Lyric and caption templates |
| Monoton-Regular.ttf | Monoton | OFL 1.1 | github.com/google/fonts/tree/main/ofl/monoton | Lyric and caption templates |
| VT323-Regular.ttf | VT323 | OFL 1.1 | github.com/google/fonts/tree/main/ofl/vt323 | Lyric and caption templates |
| PressStart2P-Regular.ttf | Press Start 2P | OFL 1.1 | github.com/google/fonts/tree/main/ofl/pressstart2p | Lyric and caption templates |
| ReenieBeanie.ttf | Reenie Beanie | OFL 1.1 | github.com/google/fonts/tree/main/ofl/reeniebeanie | Lyric and caption templates |
| GochiHand-Regular.ttf | Gochi Hand | OFL 1.1 | github.com/google/fonts/tree/main/ofl/gochihand | Lyric and caption templates |
| RubikMonoOne-Regular.ttf | Rubik Mono One | OFL 1.1 | github.com/google/fonts/tree/main/ofl/rubikmonoone | Lyric and caption templates |
| PermanentMarker-Regular.ttf | Permanent Marker | Apache 2.0 | github.com/google/fonts/tree/main/apache/permanentmarker | Lyric and caption templates |
| HomemadeApple-Regular.ttf | Homemade Apple | Apache 2.0 | github.com/google/fonts/tree/main/apache/homemadeapple | Lyric and caption templates |
| SpecialElite-Regular.ttf | Special Elite | Apache 2.0 | github.com/google/fonts/tree/main/apache/specialelite | Lyric and caption templates |

The files are the upstream builds, unchanged. They are static (one weight per file) on purpose: libass draws only the default weight of a variable font.

## Old font names

Saved styles, presets and projects that name an old font keep working: `lyric-core.cjs` (`fontIdFor`) maps the old class, label, family or file name to the replacement when they load.

## How the fonts reach a video

`lyric-studio.cjs` copies the template's font (or the one picked under "Change the look") into the render folder and ffmpeg's `subtitles` filter gets it as `fontsdir`. The preview on the page is made the same way, only smaller. Each word is placed and sized with the letter widths read from the font file (`lyric-core.cjs` `readFont`).
