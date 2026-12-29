"""Average advance per character (em) of caption text in each caption font, upper and mixed case.
Used to size caption lines so they fit the safe width (viral-captions FONT_EM)."""
import glob, os, json
from PIL import ImageFont
SAMPLE = ("so yeah i was there i made seven hundred this year nobody tells you this money moves fast when you listen "
          "this beat broke the internet because of one weird drum trick most hits use a standard four on the floor kick")
fonts = {os.path.basename(f): f for f in glob.glob(os.path.expanduser('~/agent-apps/openshorts/fonts/*.ttf'))}
fonts['Impact'] = r'C:/Windows/Fonts/impact.ttf'
fonts['Georgia'] = r'C:/Windows/Fonts/georgiab.ttf'
fonts['Segoe Script'] = r'C:/Windows/Fonts/segoesc.ttf'
out = {}
for name, f in fonts.items():
    if not os.path.exists(f):
        continue
    ft = ImageFont.truetype(f, 1000)
    out[name] = {'upper': round(ft.getlength(SAMPLE.upper()) / 1000 / len(SAMPLE), 3), 'mixed': round(ft.getlength(SAMPLE) / 1000 / len(SAMPLE), 3)}
print(json.dumps(out, indent=1))
