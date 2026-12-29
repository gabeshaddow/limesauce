"""Build a model-presets.json for the models on this PC, from real evidence only.

The shipped config/model-presets.json holds official models only. Write the result for your own models to the app's data
folder (see README.md); never put them in config/.

Inputs (all produced by the fetch scripts next to this file, or by tests):
  --catalog   JSON dump of local-models.cjs catalog() (name, base, kind, role, action, baseCkpt)
  --settings  civitai-settings.json (creator showcase images + meta per file, public Civitai API, no key)
  --models    civitai-models.json (Civitai model tags + description per model id)
  --objinfo   ComfyUI GET /object_info dump (sampler/scheduler/clip type lists)
  --templates ComfyUI comfyui_workflow_templates_json/templates dir (official family settings)
Outputs: --out model-presets.json and --evidence civitai-evidence.json

Rule: a value is written only when a source confirms it; otherwise the literal
string "unverified" is written and the field is listed in `unverified`.
"""
import argparse, collections, json, os, re, statistics, datetime

ap = argparse.ArgumentParser()
for a in ('catalog', 'settings', 'models', 'objinfo', 'templates', 'out', 'evidence'):
    ap.add_argument('--' + a, required=True)
A = ap.parse_args()
U = 'unverified'
cat = json.load(open(A.catalog, encoding='utf-8'))
S = json.load(open(A.settings, encoding='utf-8'))
M = json.load(open(A.models, encoding='utf-8'))
OI = json.load(open(A.objinfo, encoding='utf-8'))
SAMPLERS = set(OI['KSampler']['input']['required']['sampler_name'][0])
SCHEDULERS = set(OI['KSampler']['input']['required']['scheduler'][0])
CLIP_TYPES = set(OI['CLIPLoader']['input']['required']['type'][0])
models_by_file = {v['file']: v for v in M.values()}

def template_nodes(name):
    d = json.load(open(os.path.join(A.templates, name), encoding='utf-8'))
    ns = list(d.get('nodes', []))
    for sg in (d.get('definitions') or {}).get('subgraphs', []) or []: ns += sg.get('nodes', [])
    out = collections.defaultdict(list)
    for n in ns: out[n.get('type')].append(n.get('widgets_values'))
    return out

# ---------- families (official ComfyUI templates installed with ComfyUI) ----------
fam = {}
t = template_nodes('image_krea2_turbo_t2i.json'); ks = t['KSampler'][0]; cl = t['CLIPLoader'][0]
fam['krea2'] = {'label': 'Krea 2', 'kind': 'image', 'loader': 'UNETLoader', 'textEncoder': {'name': cl[0], 'clipType': cl[1]}, 'vae': t['VAELoader'][0][0],
                'negativeMode': 'zero-out', 'negative': None, 'steps': ks[2], 'cfg': ks[3], 'sampler': ks[4], 'scheduler': ks[5], 'width': t['EmptyLatentImage'][0][0], 'height': t['EmptyLatentImage'][0][1],
                'loraStrength': t['LoraLoaderModelOnly'][0][1], 'style': None,
                'sources': {'*': 'ComfyUI official template image_krea2_turbo_t2i.json (UNETLoader + CLIPLoader type krea2 + VAELoader, ConditioningZeroOut negative, KSampler 8 steps cfg 1 euler simple, LoRA 0.8)'}}
# The diffusion model the official Krea 2 Turbo template loads (Comfy-Org/Krea-2 repack). When it is installed it
# becomes the preferred base of every Krea 2 LoRA whose creator examples ran on Krea 2 Turbo.
fam['krea2']['officialBase'] = t['UNETLoader'][0][0]
fam['krea2']['sources']['officialBase'] = 'ComfyUI official template image_krea2_turbo_t2i.json UNETLoader (weight_dtype default)'
TURBO_EXAMPLES = re.compile(r'krea2.?turbo', re.I)
t = template_nodes('image_anima_base_v1.json'); ks = t['KSampler'][0]; cl = t['CLIPLoader'][0]
neg = [w[0] for w in t['CLIPTextEncode'] if w and 'worst quality' in w[0]][0]
fam['anima'] = {'label': 'Anima', 'kind': 'image', 'loader': 'UNETLoader', 'textEncoder': {'name': cl[0], 'clipType': cl[1]}, 'vae': t['VAELoader'][0][0],
                'negativeMode': 'text', 'negative': neg, 'steps': ks[2], 'cfg': ks[3], 'sampler': ks[4], 'scheduler': ks[5], 'width': t['EmptyLatentImage'][0][0], 'height': t['EmptyLatentImage'][0][1],
                'loraStrength': U, 'style': 'anime',
                'sources': {'*': 'ComfyUI official template image_anima_base_v1.json (CLIPLoader qwen_3_06b_base type stable_diffusion, qwen_image_vae, KSampler 30 steps cfg 4 euler simple, 1024x1024, negative text)',
                            'style': 'official Anima templates prompt anime only; Anima style models recommend negative realistic, photorealistic'}}
fam['sd15'] = {'label': 'SD 1.5', 'kind': 'image', 'loader': 'CheckpointLoaderSimple', 'textEncoder': 'built-in', 'vae': 'built-in', 'negativeMode': 'text', 'negative': U,
               'steps': U, 'cfg': U, 'sampler': U, 'scheduler': U, 'width': 512, 'height': 512, 'loraStrength': U, 'style': None,
               'sources': {'loader': 'all-in-one checkpoint: CheckpointLoaderSimple outputs MODEL, CLIP and VAE (object_info)', 'width': 'SD 1.5 native 512 (existing latentSizeFor)', 'height': 'SD 1.5 native 512 (existing latentSizeFor)'}}
fam['illustrious'] = {'label': 'Illustrious (SDXL)', 'kind': 'image', 'loader': 'CheckpointLoaderSimple', 'textEncoder': 'built-in', 'vae': 'built-in', 'negativeMode': 'text', 'negative': U,
                      'steps': U, 'cfg': U, 'sampler': U, 'scheduler': U, 'width': 1024, 'height': 1024, 'loraStrength': U, 'style': 'anime',
                      'sources': {'loader': 'all-in-one SDXL checkpoint: CheckpointLoaderSimple', 'width': 'SDXL native 1024', 'height': 'SDXL native 1024', 'style': 'Illustrious is an anime/illustration SDXL family (Civitai tags of community Illustrious models: anime, 2d, illustration)'}}
# Same build as Illustrious, no look of their own. Fast versions (Lightning, Turbo, Hyper, LCM) are ruled in model-presets.cjs.
for _id, _label in (('sdxl', 'SDXL'), ('pony', 'Pony (SDXL)')):
    fam[_id] = {**fam['illustrious'], 'label': _label, 'style': None, 'sources': {k: v for k, v in fam['illustrious']['sources'].items() if k != 'style'}}
t = template_nodes('video_minimax_h3_r2v.json'); cl = t['CLIPLoader'][0]
fam['minimax-h3'] = {'label': 'MiniMax H3', 'kind': 'video', 'loader': 'UNETLoader', 'textEncoder': {'name': cl[0], 'clipType': cl[1]}, 'vae': 'minimax_h3_video_vae_fp16.safetensors',
                     'negativeMode': 'engine', 'negative': U, 'steps': U, 'cfg': U, 'sampler': U, 'scheduler': U, 'width': U, 'height': U, 'loraStrength': U, 'style': None,
                     'sources': {'textEncoder': 'ComfyUI official template video_minimax_h3_r2v.json (CLIPLoader type minimax)', 'vae': 'local h3VideoWorkflow (template uses the int8 copy of the same VAE)', 'loader': 'official template UNETLoader'},
                     'note': 'Video engines keep their own graph (h3VideoWorkflow); presets add trigger words and LoRA strength only.'}
t = template_nodes('video_wan_animate2.json'); cl = t['CLIPLoader'][0]
fam['wan'] = {'label': 'Wan', 'kind': 'video', 'loader': 'UNETLoader', 'textEncoder': {'name': cl[0], 'clipType': cl[1]}, 'vae': 'wan_2.1_vae.safetensors', 'negativeMode': 'engine', 'negative': U,
              'steps': U, 'cfg': U, 'sampler': U, 'scheduler': U, 'width': U, 'height': U, 'loraStrength': U, 'style': None,
              'sources': {'textEncoder': 'ComfyUI official template video_wan_animate2.json (umt5_xxl, CLIPLoader type wan)', 'vae': 'local Wan workflows (wan_2.1_vae)', 'loader': 'official template UNETLoader'},
              'note': 'Video engines keep their own graph (wanVaceVideoWorkflow / wan22AnimateVideoWorkflow).'}
fam['ltx'] = {'label': 'LTX 2.5', 'kind': 'video', 'loader': 'UNETLoader', 'textEncoder': U, 'vae': U, 'negativeMode': 'engine', 'negative': U, 'steps': U, 'cfg': U, 'sampler': U, 'scheduler': U,
              'width': U, 'height': U, 'loraStrength': U, 'style': None, 'sources': {}, 'note': 'No Create engine: LTX weights are not fully installed (catalog/local.ts hides LTX).'}
fam['qwen-image'] = {'label': 'Qwen-Image 2.1', 'kind': 'image', 'loader': U, 'textEncoder': U, 'vae': U, 'installed': False, 'sources': {}, 'note': 'No ComfyUI-loadable Qwen-Image 2.1 base installed (only the diffusers folder).'}
fam['zimage'] = {'label': 'Z-Image Base', 'kind': 'image', 'loader': U, 'textEncoder': U, 'vae': U, 'installed': False, 'sources': {}, 'note': 'No Z-Image base installed.'}
fam['music'] = {'label': 'YuE2 music', 'kind': 'music', 'loader': 'CheckpointLoaderSimple', 'sources': {'loader': 'generateMusic in local-models.cjs'}, 'note': 'Music Generator only.'}
for f in fam.values():
    if isinstance(f.get('textEncoder'), dict): assert f['textEncoder']['clipType'] in CLIP_TYPES, f
    for k in ('sampler',):
        if f.get(k) not in (None, U): assert f[k] in SAMPLERS
    if f.get('scheduler') not in (None, U): assert f['scheduler'] in SCHEDULERS

def family_of(base, name):
    b = (base or '').lower(); n = name.lower()
    if 'krea' in b or (not b and 'krea' in n): return 'krea2'
    if re.search(r'anima(?!te)', b) or (not b and re.search(r'anima(?!te)', n)): return 'anima'
    if b.startswith('sd 1.5'): return 'sd15'
    if 'illustrious' in b or 'noobai' in b: return 'illustrious'
    if 'pony' in b: return 'pony'
    if 'sdxl' in b: return 'sdxl'
    if 'minimax' in b or 'h3' in b or (not b and re.search(r'minimax|(^|[_\s-])h3', n)): return 'minimax-h3'
    if 'wan' in b or (not b and 'wan' in n): return 'wan'
    if 'ltx' in b or (not b and 'ltx' in n): return 'ltx'
    if 'qwen' in b: return 'qwen-image'
    if 'zimage' in b.replace(' ', '') or 'z-image' in b: return 'zimage'
    if 'yue' in b or 'yue' in n: return 'music'
    return None

# ---------- sampler names as Civitai writes them -> ComfyUI ----------
A1111 = {'euler a': ('euler_ancestral', None), 'euler': ('euler', None), 'dpm++ 2m karras': ('dpmpp_2m', 'karras'), 'dpm++ 2m': ('dpmpp_2m', None),
         'dpm++ 2m sde': ('dpmpp_2m_sde', None), 'dpm++ 3m sde': ('dpmpp_3m_sde', None), 'er sde': ('er_sde', None)}
def norm_sampler(s):
    if not s: return (None, None)
    k = str(s).strip().lower()
    if k in A1111: return A1111[k]
    k2 = k.replace(' ', '_')
    if k2 in SAMPLERS: return (k2, None)
    for sch in sorted(SCHEDULERS, key=len, reverse=True):  # Civitai joins sampler_scheduler (er_sde_simple)
        if k2.endswith('_' + sch) and k2[:-len(sch) - 1] in SAMPLERS: return (k2[:-len(sch) - 1], sch)
    return (None, None)
def norm_sched(s):
    if not s: return None
    k = str(s).strip().lower().replace(' ', '_')
    return k if k in SCHEDULERS else None
def num(v):
    try: return float(v)
    except Exception: return None
def mode(xs):
    xs = [x for x in xs if x not in (None, '')]
    if not xs: return None, 0, 0
    v, c = collections.Counter(xs).most_common(1)[0]
    return v, c, len(xs)

def evidence(f):
    r = S.get(f) or {}
    ex = r.get('examples') or []
    stem = re.sub(r'\.safetensors$', '', f).lower()
    samp, sch, steps, cfg, size, ls, negs, bases, aspects = [], [], [], [], [], [], [], [], []
    for e in ex:
        c = e.get('comfy') or {}
        s1, s2 = norm_sampler(c.get('sampler') or e.get('sampler'))
        samp.append(s1); sch.append(norm_sched(c.get('scheduler') or e.get('scheduler')) or s2)
        steps.append(num(c.get('steps') if c.get('steps') is not None else e.get('steps')))
        cfg.append(num(c.get('cfg') if c.get('cfg') is not None else e.get('cfg')))
        sz = f"{c['w']}x{c['h']}" if c.get('w') and not isinstance(c.get('w'), list) else e.get('size')
        if e.get('w') and e.get('h'): aspects.append(round(e['w'] / e['h'], 2))  # published image size can be upscaled; only its shape is kept
        size.append(sz if sz and re.match(r'^\d+x\d+$', str(sz)) else None)
        negs.append((e.get('negative') or '').strip() or None)
        bases.append(c.get('unet') or c.get('ckpt') or e.get('model'))
        st = None
        for name, w in (c.get('loras') or []):
            nn = str(name or '').lower().replace('\\', '/').split('/')[-1].replace('.safetensors', '')
            if nn and (nn[:10] in stem or stem[:10] in nn): st = num(w)
        m = re.search(r'<lora:([^:>]+):([\d.]+)>', e.get('prompt') or '')
        if st is None and m and (m.group(1).lower()[:8] in stem or stem[:8] in m.group(1).lower()): st = num(m.group(2))
        if st is None:
            for name, w, ty in e.get('resources') or []:
                if ty and 'lora' in str(ty).lower() and name and (stem[:8] in str(name).lower() or str(name).lower()[:8] in stem): st = num(w)
        if st is None:
            for mv, w, ty in e.get('civitaiResources') or []:
                if mv == r.get('versionId') and w is not None: st = num(w)
        ls.append(st)
    st_ = [x for x in steps if x]; cf = [x for x in cfg if x is not None]; lv = [x for x in ls if x is not None]
    return {'n': len(ex), 'versionId': r.get('versionId'), 'modelId': r.get('modelId'), 'baseModel': r.get('baseModel'), 'trainedWords': r.get('trainedWords'),
            'modelName': r.get('modelName'), 'versionName': r.get('versionName'),
            'sampler': mode(samp), 'scheduler': mode(sch), 'steps': (statistics.median(st_), len(st_)) if st_ else None, 'cfg': (statistics.median(cf), len(cf)) if cf else None,
            'size': mode(size), 'loraStrength': (statistics.median(lv), len(lv), sorted(set(lv))) if lv else None, 'negative': mode(negs), 'basesUsed': mode(bases), 'aspect': mode(aspects),
            'description': r.get('description') or ''}

def clean_words(ws):
    out = []
    for w in ws or []:
        w = re.sub(r'\s+', ' ', str(w)).strip().strip(',').strip()
        if not w or w.startswith('---'): continue
        out.append(w)
    return out

PHOTO = {'photorealistic', 'realistic', 'photography', 'realism', 'photoshoot', 'raw photo', 'photorealism', 'studio photography', 'photo'}
ILLU = {'anime', 'illustration', '2d', 'cartoon', 'paint', 'manga', 'akira toriyama', 'novelai'}
def style_for(f, family, tags):
    tags = {str(t).lower() for t in tags or []}
    if tags & ILLU: return ('illustration' if tags & {'paint', 'illustration', 'cartoon'} and 'anime' not in tags else 'anime'), 'Civitai tags: ' + ', '.join(sorted(tags & ILLU))
    if '3d' in tags and family == 'anima': return 'anime-3d', 'Civitai tags: 3d (Anima family)'
    if tags & PHOTO and family not in ('anima', 'illustrious'): return 'photo', 'Civitai tags: ' + ', '.join(sorted(tags & PHOTO))
    return None, None

installed = [m for m in cat if m.get('role') != 'dependency']
bases_by_family = collections.defaultdict(list)
for m in installed:
    if m.get('action') in ('generate', 'load'):
        fm = family_of(m.get('base'), m['name'])
        if fm: bases_by_family[fm].append(m['name'])

out_models, ev_dump = {}, {}
for m in cat:
    f = m['name']
    role = m.get('role')
    if m.get('kind') == 'Workflow' or role == 'workflow' or not re.search(r'\.(safetensors|ckpt)$', f, re.I):
        continue
    fm = family_of(m.get('base'), f)
    is_lora = bool(re.search('lora', str(m.get('kind')) + f, re.I)) or m.get('action') in ('lora', 'lora-load')
    if role == 'dependency':
        used = [k for k, v in fam.items() if isinstance(v.get('textEncoder'), dict) and v['textEncoder']['name'] == f or v.get('vae') == f]
        out_models[f] = {'role': 'support', 'family': used[0] if used else None, 'usedBy': used, 'loader': 'CLIPLoader' if any(isinstance(fam[k].get('textEncoder'), dict) and fam[k]['textEncoder']['name'] == f for k in used) else ('VAELoader' if used else U),
                         'note': 'Support file: never a Create model. Loaded inside a workflow, never as a checkpoint.', 'sources': {'usedBy': 'family textEncoder/vae (official templates)', 'loader': 'family ' + used[0] + ' wiring: ' + ('CLIPLoader text encoder' if isinstance(fam[used[0]].get('textEncoder'), dict) and fam[used[0]]['textEncoder']['name'] == f else 'VAELoader')} if used else {}, 'unverified': [] if used else ['loader']}
        out_models[f]['verified'] = bool(used)
        continue
    ev = evidence(f); ev_dump[f] = {k: v for k, v in ev.items() if k != 'description'}
    cv = models_by_file.get(f) or {}
    p = {'role': 'lora' if is_lora else ('music' if fm == 'music' else 'base'), 'family': fm, 'title': m.get('title') or f, 'sources': {}, 'unverified': []}
    if ev.get('versionId'):
        p['civitai'] = {'modelId': ev['modelId'], 'versionId': ev['versionId'], 'url': f"https://civitai.com/models/{ev['modelId']}?modelVersionId={ev['versionId']}", 'baseModel': ev['baseModel']}
    F = fam.get(fm) or {}
    src_ex = lambda what, k, n: f"Civitai creator examples for version {ev['versionId']}: {what} in {k} of {n}"
    def setv(field, value, source):
        if value is None or value == U: p[field] = U; p['unverified'].append(field)
        else: p[field] = value; p['sources'][field] = source
    # family-level wiring the model needs
    if p['role'] == 'base':
        p['loader'] = F.get('loader', U)
        if p['loader'] == U: p['unverified'].append('loader')
        else: p['sources']['loader'] = f"family {fm}: " + (F.get('sources', {}).get('loader') or F.get('sources', {}).get('*', ''))[:160]
    if p['role'] == 'lora':
        p['loraLoader'] = 'LoraLoaderModelOnly' if fm in ('krea2', 'anima', 'minimax-h3', 'wan', 'ltx') else 'LoraLoader'
        p['compatibleBases'] = sorted(bases_by_family.get(fm, []))
        p['preferredBase'] = m.get('baseCkpt') if m.get('baseCkpt') in p['compatibleBases'] else (p['compatibleBases'][0] if p['compatibleBases'] else None)
        p['sources']['compatibleBases'] = f"installed base models of family {fm} (Civitai baseModel {ev.get('baseModel')!r})"
        ob, ran = F.get('officialBase'), (ev.get('basesUsed') or [None])[0]
        if ob and ob in p['compatibleBases'] and ran and TURBO_EXAMPLES.search(ran):
            p['compatibleBases'] = [ob] + [b for b in p['compatibleBases'] if b != ob]
            p['preferredBase'] = ob
            p['sources']['preferredBase'] = f"creator examples ran on Krea 2 Turbo ({ran}, {ev['basesUsed'][1]} of {ev['basesUsed'][2]}); {ob} is the official Comfy-Org Krea 2 Turbo file"
        elif ob and p['preferredBase'] == ob:
            # No creator evidence for Turbo: keep the previous default (the first other installed base).
            rest = [b for b in p['compatibleBases'] if b != ob]
            if rest: p['preferredBase'] = rest[0]
    if F.get('textEncoder') is not None:
        setv('textEncoder', F['textEncoder'], f'family {fm} ' + (F['sources'].get('textEncoder') or F['sources'].get('*') or F['sources'].get('loader') or '')[:160])
        setv('vae', F.get('vae'), f'family {fm} ' + (F['sources'].get('vae') or F['sources'].get('*') or '')[:160])
    # trigger words
    tw = clean_words(ev.get('trainedWords'))
    if ev.get('versionId') is not None and ev.get('trainedWords') is not None:
        p['triggerWords'] = tw; p['sources']['triggerWords'] = f"Civitai trainedWords for version {ev['versionId']}" + (' (none listed)' if not tw else '')
    else:
        p['triggerWords'] = U; p['unverified'].append('triggerWords')
    p['promptPrefix'] = tw[0] if tw else ''
    desc = (cv.get('description') or '') + ' ' + ev.get('description', '')
    # sampler / scheduler / steps / cfg / size / negative from this file's creator examples
    n = ev['n']
    sm = ev['sampler']; setv('sampler', sm[0], src_ex(f'sampler {sm[0]}', sm[1], n) if sm[0] else None)
    sc = ev['scheduler']; setv('scheduler', sc[0], src_ex(f'scheduler {sc[0]}', sc[1], n) if sc[0] else None)
    stp = ev['steps']; setv('steps', int(stp[0]) if stp else None, src_ex(f'median steps {int(stp[0])}', stp[1], n) if stp else None)
    cg = ev['cfg']; setv('cfg', cg[0] if cg else None, src_ex(f'median cfg {cg[0]}', cg[1], n) if cg else None)
    sz = ev['size']
    if sz[0]:
        w, h = map(int, sz[0].split('x')); setv('width', w, src_ex(f'size {sz[0]}', sz[1], n)); setv('height', h, src_ex(f'size {sz[0]}', sz[1], n))
    else:
        setv('width', None, None); setv('height', None, None)
    asp = ev['aspect']
    if asp[0]: p['aspect'] = asp[0]; p['sources']['aspect'] = src_ex(f'image shape w/h {asp[0]}', asp[1], n)
    ng = ev['negative']
    if F.get('negativeMode') == 'zero-out':
        p['negative'] = None; p['sources']['negative'] = 'family krea2: negative is ConditioningZeroOut at cfg 1 (official template)'
    else:
        mneg = re.search(r'recommen\w*\s+negs?\s*[-:]\s*([^.!]+?)(?:\s+Special|\s+Hey|$)', desc, re.I)
        if mneg: setv('negative', mneg.group(1).strip(), 'Civitai creator description (recommended negs)')
        else: setv('negative', ng[0], src_ex('negative prompt', ng[1], n) if ng[0] else None)
    if p['role'] == 'lora':
        ls = ev['loraStrength']
        mr = re.search(r'strength[^0-9]{0,30}([\d.]+)\s*[-~]\s*([\d.]+)', desc, re.I)
        m1 = re.search(r'recommended model strength:\s*([\d.]+)', desc, re.I)
        if m1: setv('loraStrength', float(m1.group(1)), f"Civitai creator description: 'Recommended Model Strength: {m1.group(1)}'")
        elif mr and 0 < float(mr.group(1)) <= 2 and 0 < float(mr.group(2)) <= 2:
            lo, hi = float(mr.group(1)), float(mr.group(2)); setv('loraStrength', round((lo + hi) / 2, 2), f"Civitai creator description: strength {lo}-{hi} (midpoint)"); p['loraStrengthRange'] = [lo, hi]
        elif ls: setv('loraStrength', round(ls[0], 2), src_ex(f'LoRA weight {round(ls[0], 2)} (seen {ls[2]})', ls[1], n))
        else: setv('loraStrength', None, None)
    st, sst = style_for(f, fm, cv.get('tags'))
    if st is None and fm == 'anima': st, sst = 'anime', fam['anima']['sources']['style']
    if st is None and fm == 'illustrious': st, sst = 'anime', fam['illustrious']['sources']['style']
    p['style'] = st
    if sst: p['sources']['style'] = sst
    if ev.get('basesUsed') and ev['basesUsed'][0]: p['examplesRanOn'] = ev['basesUsed'][0]
    if cv.get('tags') is not None: p['civitaiTags'] = cv['tags'][:12]
    if p['role'] == 'music': p['note'] = 'Music Generator only (YuE2).'
    if fm in ('minimax-h3', 'wan', 'ltx'): p['appliesTo'] = 'trigger words and LoRA strength; the video engine keeps its own sampler graph'
    if fm in ('qwen-image', 'zimage'): p['note'] = 'No matching base installed: cannot run in Create.'
    if p['role'] == 'music':
        for k in ('sampler', 'scheduler', 'steps', 'cfg', 'width', 'height', 'negative', 'textEncoder', 'vae'):
            p.pop(k, None)
        p['unverified'] = [k for k in p['unverified'] if k == 'triggerWords']
    if p['role'] == 'base' and F.get('officialBase') == f:
        # The official base has no Civitai page: its settings are the official template's own values.
        src = 'ComfyUI official template image_krea2_turbo_t2i.json (the file it loads): KSampler 8 steps cfg 1 euler simple, 1024x1024'
        p['title'] = 'Krea 2 Turbo (official, Comfy-Org fp8 repack)'
        for k in ('sampler', 'scheduler', 'steps', 'cfg', 'width', 'height'):
            p[k] = F[k]; p['sources'][k] = src
        p['triggerWords'] = []; p['promptPrefix'] = ''; p['sources']['triggerWords'] = 'official base model: no trigger words'
        p['unverified'] = [k for k in p['unverified'] if k not in ('sampler', 'scheduler', 'steps', 'cfg', 'width', 'height', 'triggerWords')]
        p['license'] = 'Krea 2 Community License v.1 (not an open licence); read and accept it before use; notice: LICENSE-Krea-2.txt next to the file'
        p['source'] = 'https://huggingface.co/Comfy-Org/Krea-2/blob/main/diffusion_models/' + f
    p['verified'] = not p['unverified']
    out_models[f] = p

doc = {'version': 1, 'generatedAt': datetime.datetime.now().isoformat(timespec='seconds'),
       'about': 'Per-model generation presets. Every value comes from the model\'s public Civitai page (creator examples, trained words, description) or ComfyUI\'s official workflow templates; anything not confirmed is the string "unverified" and falls back to the family value, then to the app default. Rebuild: scripts/model-presets/README.md.',
       'styleWords': {'photo': ['photorealistic', 'photo-realistic', 'photorealism', 'photograph', 'photography', 'photo', 'raw photo', 'dslr', '85mm', '50mm', '35mm', 'lens', 'realistic skin', 'hyperrealistic', 'film grain'],
                      'illustration': ['anime', 'manga', 'illustration', 'cartoon', 'cel shading', '2d', 'drawing', 'painting', 'sketch']},
       'families': fam, 'models': dict(sorted(out_models.items(), key=lambda kv: kv[0].lower()))}
json.dump(doc, open(A.out, 'w', encoding='utf-8'), indent=1, ensure_ascii=False)
json.dump(ev_dump, open(A.evidence, 'w', encoding='utf-8'), indent=1, ensure_ascii=False)
gen = [v for v in out_models.values() if v['role'] in ('base', 'lora', 'music')]
print('models', len(out_models), 'generative', len(gen), 'fully verified', sum(1 for v in gen if v['verified']), 'with unverified fields', sum(1 for v in gen if not v['verified']),
      'support', sum(1 for v in out_models.values() if v['role'] == 'support'))
