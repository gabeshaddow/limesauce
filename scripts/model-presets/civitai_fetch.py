"""Fetch public Civitai metadata (no key) for every model file in cache.json.
Writes civitai-raw.json: {file: {version, images:[meta...], source}}"""
import json, re, time, urllib.request, urllib.error, os, sys
CACHE = os.environ.get('MP_CACHE', os.path.join(os.path.expanduser('~'), 'models', '_model_browser', 'cache.json'))
OUT = os.path.join(os.environ.get('MP_WORK', '.'), 'civitai-raw.json')
cache = json.load(open(CACHE, encoding='utf-8'))
raw = json.load(open(OUT, encoding='utf-8')) if os.path.exists(OUT) else {}
def get(url):
    for i in range(3):
        try:
            req = urllib.request.Request(url, headers={'User-Agent': 'MissionControl-presets/1.0'})
            with urllib.request.urlopen(req, timeout=30) as r:
                return json.loads(r.read().decode('utf-8'))
        except urllib.error.HTTPError as e:
            if e.code == 404: return {'_404': True}
            if e.code == 429: time.sleep(10); continue
            return {'_error': e.code}
        except Exception as e:
            time.sleep(3); err = str(e)
    return {'_error': 'net'}
for key, e in cache.items():
    f = e.get('file')
    if not f or f in raw: continue
    url = (e.get('civitai') or {}).get('url') or ''
    m = re.search(r'modelVersionId=(\d+)', url)
    if m:
        vid = m.group(1); ver = get(f'https://civitai.com/api/v1/model-versions/{vid}'); src = 'cache-url'
    elif e.get('sha256'):
        ver = get(f"https://civitai.com/api/v1/model-versions/by-hash/{e['sha256']}"); src = 'by-hash'
        vid = ver.get('id') if isinstance(ver, dict) else None
    else:
        raw[f] = {'source': 'none'}; continue
    time.sleep(1)
    imgs = []
    if vid and not ver.get('_404') and not ver.get('_error'):
        r = get(f'https://civitai.com/api/v1/images?modelVersionId={vid}&limit=40&nsfw=X&sort=Most%20Reactions')
        for it in (r.get('items') or []):
            if it.get('meta'): imgs.append({'meta': it['meta'], 'w': it.get('width'), 'h': it.get('height'), 'user': it.get('username')})
        time.sleep(1)
    keep = {}
    if isinstance(ver, dict):
        for k in ('id', 'modelId', 'name', 'baseModel', 'trainedWords', 'description', '_404', '_error'):
            if k in ver: keep[k] = ver[k]
        keep['modelName'] = (ver.get('model') or {}).get('name'); keep['modelType'] = (ver.get('model') or {}).get('type')
        keep['creator'] = (ver.get('creator') or {}).get('username') if isinstance(ver.get('creator'), dict) else None
    raw[f] = {'source': src, 'version': keep, 'images': imgs}
    print(f, src, keep.get('baseModel'), keep.get('trainedWords'), len(imgs), flush=True)
    json.dump(raw, open(OUT, 'w', encoding='utf-8'), indent=1)
json.dump(raw, open(OUT, 'w', encoding='utf-8'), indent=1)
print('done', len(raw))
