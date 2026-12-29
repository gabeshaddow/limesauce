# Model presets

A `model-presets.json` is built from evidence, never typed by hand. It lists every model on this PC, so it belongs in the
app's data folder (`%APPDATA%/CommandCenter/model-presets.json`), where LimeSauce lays it over the shipped
`config/model-presets.json`. The shipped file holds official models only (`tests/shipped-models.test.cjs` checks it):

1. `node scripts/model-presets/catalog-dump.cjs WORK/cat.json` (set CC_MODELS_ROOT if the library is not the paths.cjs default)
2. `MP_WORK=WORK python scripts/model-presets/civitai_fetch.py` (public Civitai API, no key: version per file from cache.json, by-hash fallback)
3. `MP_WORK=WORK python scripts/model-presets/civitai_settings.py` (creator showcase images with generation metadata)
4. `MP_WORK=WORK python scripts/model-presets/civitai_models.py` (tags and description)
5. `curl http://127.0.0.1:8288/object_info -o WORK/object_info.json`
6. `python scripts/model-presets/build_presets.py --catalog WORK/cat.json --settings WORK/civitai-settings.json --models WORK/civitai-models.json --objinfo WORK/object_info.json --templates <ComfyUI python_embeded>/Lib/site-packages/comfyui_workflow_templates_json/templates --out WORK/model-presets.json --evidence WORK/civitai-evidence.json`
7. Look it over, then copy it to the data folder.

Family wiring (loader, text encoder + CLIPLoader type, VAE, family sampler values) comes from ComfyUI's official templates.
Per-model values come from the model's Civitai creator examples, trained words and description. Anything else is "unverified"
and falls back at run time: LoRA -> base model -> family -> app default (model-presets.cjs resolve). The file in the data folder can also hold `show`, `route`, `effects`, `stills`, `motionRepair` and
`chatModel`: see the top of model-presets.cjs. Check: `node --test tests/model-presets.test.cjs`.
