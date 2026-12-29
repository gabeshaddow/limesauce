import json, os, re, time, urllib.request
HERE = os.environ.get('MP_WORK', '.')  # work folder for the fetched JSON
agg = json.load(open(os.path.join(HERE, 'civitai-agg.json'), encoding='utf-8'))
OUT = os.path.join(HERE, 'civitai-models.json')
res = json.load(open(OUT, encoding='utf-8')) if os.path.exists(OUT) else {}
def get(url):
    for i in range(3):
        try:
            req = urllib.request.Request(url, headers={'User-Agent': 'MissionControl-presets/1.0'})
            with urllib.request.urlopen(req, timeout=40) as r: return json.loads(r.read().decode('utf-8'))
        except Exception: time.sleep(5)
    return {}
for f, a in agg.items():
    mid = a.get('modelId')
    if not mid or str(mid) in res: continue
    m = get(f'https://civitai.com/api/v1/models/{mid}')
    desc = re.sub(r'\s+', ' ', re.sub(r'<[^>]+>', ' ', m.get('description') or ''))
    res[str(mid)] = {'file': f, 'name': m.get('name'), 'type': m.get('type'), 'tags': m.get('tags'), 'description': desc[:2500]}
    time.sleep(1)
json.dump(res, open(OUT, 'w', encoding='utf-8'), indent=1, ensure_ascii=False)
print('models', len(res))
