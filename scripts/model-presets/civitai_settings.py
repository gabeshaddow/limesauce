"""Second pass: read creator showcase images (with meta) from each version and extract settings.
Writes civitai-settings.json: {file: {versionId, baseModel, trainedWords, examples:[{sampler,scheduler,steps,cfg,w,h,loraStrength,unet,clipType,negative,prompt}]}}"""
import json, re, time, urllib.request, os
HERE = os.environ.get('MP_WORK', '.')  # work folder for the fetched JSON
raw = json.load(open(os.path.join(HERE, 'civitai-raw.json'), encoding='utf-8'))
OUT = os.path.join(HERE, 'civitai-settings.json')
res = json.load(open(OUT, encoding='utf-8')) if os.path.exists(OUT) else {}
def get(url):
    for i in range(3):
        try:
            req = urllib.request.Request(url, headers={'User-Agent': 'MissionControl-presets/1.0'})
            with urllib.request.urlopen(req, timeout=40) as r: return json.loads(r.read().decode('utf-8'))
        except Exception as e:
            time.sleep(5)
    return {}
def from_comfy(comfy, file):
    out = {}
    try:
        c = json.loads(comfy) if isinstance(comfy, str) else comfy
        p = c.get('prompt') or c
    except Exception: return out
    stem = re.sub(r'\.safetensors$', '', file).lower()
    for nid, n in p.items():
        if not isinstance(n, dict): continue
        ct = n.get('class_type'); i = n.get('inputs') or {}
        if ct in ('KSampler', 'KSamplerAdvanced'):
            out.update({k2: i.get(k1) for k1, k2 in (('sampler_name', 'sampler'), ('scheduler', 'scheduler'), ('steps', 'steps'), ('cfg', 'cfg'), ('denoise', 'denoise')) if not isinstance(i.get(k1), list)})
        elif ct == 'KSamplerSelect' and isinstance(i.get('sampler_name'), str): out['sampler'] = i['sampler_name']
        elif ct in ('BasicScheduler',):
            for k1, k2 in (('scheduler', 'scheduler'), ('steps', 'steps')):
                if not isinstance(i.get(k1), list): out[k2] = i.get(k1)
        elif ct == 'CFGGuider' and not isinstance(i.get('cfg'), list): out['cfg'] = i.get('cfg')
        elif ct in ('UNETLoader',): out['unet'] = i.get('unet_name')
        elif ct in ('CheckpointLoaderSimple',): out['ckpt'] = i.get('ckpt_name')
        elif ct == 'CLIPLoader': out['clip'] = i.get('clip_name'); out['clipType'] = i.get('type')
        elif ct in ('LoraLoaderModelOnly', 'LoraLoader'):
            ln = str(i.get('lora_name') or '').lower()
            out.setdefault('loras', []).append([i.get('lora_name'), i.get('strength_model')])
        elif ct in ('EmptyLatentImage', 'EmptySD3LatentImage', 'EmptyFlux2LatentImage'):
            if not isinstance(i.get('width'), list): out['w'] = i.get('width'); out['h'] = i.get('height')
    return out
for f, r in raw.items():
    if f in res: continue
    vid = (r.get('version') or {}).get('id')
    if not vid: res[f] = {'examples': [], 'note': 'no civitai version'}; continue
    v = get(f'https://civitai.com/api/v1/model-versions/{vid}')
    ex = []
    for im in (v.get('images') or [])[:20]:
        m = im.get('meta') or {}
        if not m: continue
        e = {'sampler': m.get('sampler'), 'scheduler': m.get('Schedule type') or m.get('scheduler'), 'steps': m.get('steps'), 'cfg': m.get('cfgScale'),
             'size': m.get('Size'), 'prompt': (m.get('prompt') or '')[:400], 'negative': (m.get('negativePrompt') or '')[:300],
             'resources': [[x.get('name'), x.get('weight'), x.get('type')] for x in (m.get('resources') or []) if isinstance(x, dict)],
             'civitaiResources': [[x.get('modelVersionId'), x.get('weight'), x.get('type')] for x in (m.get('civitaiResources') or []) if isinstance(x, dict)],
             'model': m.get('Model'), 'nsfwLevel': im.get('nsfwLevel'), 'w': im.get('width'), 'h': im.get('height')}
        if m.get('comfy'): e['comfy'] = from_comfy(m['comfy'], f)
        ex.append(e)
    desc = re.sub(r'<[^>]+>', ' ', (v.get('description') or '') + ' ' + ((v.get('model') or {}).get('description') or ''))
    res[f] = {'versionId': vid, 'modelId': v.get('modelId'), 'baseModel': v.get('baseModel'), 'trainedWords': v.get('trainedWords'), 'modelName': (v.get('model') or {}).get('name'),
              'versionName': v.get('name'), 'description': re.sub(r'\s+', ' ', desc)[:1500], 'examples': ex}
    print(f, len(ex), flush=True)
    json.dump(res, open(OUT, 'w', encoding='utf-8'), indent=1, ensure_ascii=False)
    time.sleep(1)
json.dump(res, open(OUT, 'w', encoding='utf-8'), indent=1, ensure_ascii=False)
print('done', len(res))
