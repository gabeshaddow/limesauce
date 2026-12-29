import type { ModelCatalogEntry, ModelPreviewMedia, ModelPreviewProvenance, OwnModelShow } from './api'

export type ModelPresentationInput = Pick<ModelCatalogEntry, 'name'> & Partial<ModelCatalogEntry>
export interface ModelPresentation {
  label: string
  technicalName: string
  category: string
  purpose: string
  steps: [string, string, string]
  analogy: string
  requirement: string
  isStandalone: boolean
  requiresBase: boolean
  canUse: boolean
  actionLabel: string
}

// Plain names for official files only. Any other model is described by its own page's facts and by general rules; words a
// person wrote for their own files come with the row (`own`, from their model-presets.json).
const labels: Record<string, string> = {
  'yue2_3b_int8_convrot.safetensors': 'YuE2 · song model (Music)',
  'Qwen-Image-2.1': 'Qwen Image 2.1 · image creation & editing',
  'vdn-minimax-h3': 'OpenVDN / MiniMax H3 · video model',
  'YuE2-3B': 'YuE2 · songs from lyrics',
  'minimax_h3_audio_vae_fp32.safetensors': 'MiniMax H3 · audio conversion support',
  'minimax_h3_video_vae_fp16.safetensors': 'MiniMax H3 · video conversion support (FP16)',
  'minimax_h3_video_vae_int8_convrot.safetensors': 'MiniMax H3 · video conversion support (INT8)',
  'minimax_h3_fun_controlnet_union_2.0_pruned_int8_convrot.safetensors': 'MiniMax H3 · control guidance support (Union 2.0)',
  'minimax_h3_fun_controlnet_union_pruned_int8_convrot.safetensors': 'MiniMax H3 · control guidance support (Union)',
  'qwen_image_vae.safetensors': 'Qwen Image · image conversion support',
  'wan_2.1_vae.safetensors': 'Wan 2.1 · video conversion support',
  'ema_vae_fp16.safetensors': 'VAE · media conversion support',
  'clip_vision_h.safetensors': 'CLIP Vision · reference-image support',
  'umt5_xxl_fp8_e4m3fn_scaled.safetensors': 'UMT5 · prompt-understanding support',
  'qwen3vl_4b_fp8_scaled.safetensors': 'Qwen 3 VL · visual-understanding support (4B)',
  'qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors': 'Qwen 3 VL · MiniMax H3 understanding support (32B)',
  'sam2.1_hiera_large-fp16.safetensors': 'SAM 2.1 · object-selection support',
  'sam3.1_multiplex_fp16.safetensors': 'SAM 3.1 · object-selection support',
  'seedvr2_ema_7b_fp16.safetensors': 'SEEDVR2 · restoration / upscaling support',
  'seedvr2_ema_7b_sharp_fp16.safetensors': 'SEEDVR2 · restoration support (Sharp)',
  'taef1_encoder.safetensors': 'Tiny FLUX encoder · image conversion support',
  'taef1_decoder.safetensors': 'Tiny FLUX decoder · image conversion support',
  'taesd_encoder.safetensors': 'Tiny SD encoder · image conversion support',
  'taesd_decoder.safetensors': 'Tiny SD decoder · image conversion support',
  'taesdxl_encoder.safetensors': 'Tiny SDXL encoder · image conversion support',
  'taesdxl_decoder.safetensors': 'Tiny SDXL decoder · image conversion support',
  'h3_character_swap_pro4500_1000.safetensors': 'MiniMax H3 · character-swap add-on',
  'minimax_h3_fl2va_pruned_int8_convrot.safetensors': 'MiniMax H3 · FL2VA video checkpoint',
  'minimax_h3_ref2va_pruned_int8_convrot.safetensors': 'MiniMax H3 · REF2VA video checkpoint',
  'minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors': 'MiniMax H3 · FL2V Turbo add-on (8 steps)',
  'minimax_h3_ref2v_turbo_4step_v0.1_comfyui_bf16.safetensors': 'MiniMax H3 · REF2V Turbo add-on (4 steps)',
  'minimax_h3_ref2v_turbo_8step_v1.0_768p_comfyui_bf16.safetensors': 'MiniMax H3 · REF2V Turbo add-on (8 steps, 768p)',
  'wan2.1_vace_14B_fp16.safetensors': 'Wan 2.1 · VACE video model',
  'wan2.1_14B_SCAIL_2_fp16.safetensors': 'Wan 2.1 · SCAIL 2 video model',
  'wan2.2_i2v_high_noise_14B_fp8_scaled.safetensors': 'Wan 2.2 photo to video',
  'wan2.2_i2v_low_noise_14B_fp8_scaled.safetensors': 'Wan 2.2 · photo to video, second half',
  'wan2.2_i2v_lightx2v_4steps_lora_v1_high_noise.safetensors': 'Wan 2.2 · photo to video speed add-on',
  'wan2.2_i2v_lightx2v_4steps_lora_v1_low_noise.safetensors': 'Wan 2.2 · photo to video speed add-on, second half',
  'wan2.2_animate_14B_bf16.safetensors': 'Wan 2.2 · Animate video model',
  'wan2.2_animate_14B_relight_lora_bf16.safetensors': 'Wan 2.2 · Animate relight add-on',
  'wan2.1_SCAIL_2_DPO_lora_bf16.safetensors': 'Wan 2.1 · SCAIL 2 DPO add-on',
}

/** One plain line per important model: what it is FOR, in words a director
 * would use. Shown under the title in the Studio model picker. Add-ons say
 * what they change. Only claims backed by the author card or a local run. */
const oneLiners: Record<string, string> = {
  // Swap and replace
  'h3_character_swap_pro4500_1000.safetensors': 'Swaps the person in a video for the person in your reference image, keeping pose and camera.',
  'wan2.2_i2v_high_noise_14B_fp8_scaled.safetensors': 'Turns your photo into a short video. Add a start picture and say what should move.',
  'wan2.2_animate_14B_bf16.safetensors': 'Puts the person from your photo into a source video, copying its exact motion and framing.',
  'wan2.2_animate_14B_relight_lora_bf16.safetensors': 'Wan 2.2 Animate with relighting, so the swapped-in person matches the scene light.',
  // Motion and camera add-ons
  'minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors': 'Speed add-on: H3 video in 8 steps, much faster than the full model.',
  'minimax_h3_ref2v_turbo_8step_v1.0_768p_comfyui_bf16.safetensors': 'Fast H3 video from a prompt and optional reference (8 steps, 768p). The default H3 engine.',
  'minimax_h3_ref2v_turbo_4step_v0.1_comfyui_bf16.safetensors': 'Fastest H3 draft (4 steps, lower quality). Good for testing a prompt.',
  // Make video
  'minimax_h3_ref2va_pruned_int8_convrot.safetensors': 'Full MiniMax H3 video model: prompt plus optional reference image or clip. Slower, best detail.',
  'minimax_h3_fl2va_pruned_int8_convrot.safetensors': 'Full MiniMax H3 video model (FL2VA variant). Slower than the turbo add-ons.',
  'wan2.1_vace_14B_fp16.safetensors': 'Wan 2.1 video from a prompt, a photo or a reference clip (480p, 3 to 8 seconds).',
  'wan2.1_14B_SCAIL_2_fp16.safetensors': 'Wan 2.1 SCAIL 2. In Studio this currently runs on the Wan 2.1 VACE pipeline.',
  // Other
  'wan2.1_SCAIL_2_DPO_lora_bf16.safetensors': 'Wan 2.1 SCAIL 2 DPO add-on. Not applied yet: Studio runs Wan entries on the VACE pipeline.',
  'yue2_3b_int8_convrot.safetensors': 'YuE2 song model, not an image model. Use Music to make songs.',
}

/** The hand-written one-line purpose for a model file, if there is one: the owner's own first. */
export function modelOneLiner(model: string | { name: string; own?: OwnModelShow }): string | undefined {
  return typeof model === 'string' ? oneLiners[model] : model.own?.line || oneLiners[model.name]
}

function readableName(model: ModelPresentationInput): string {
  const title = model.title?.trim()
  const source = title && !/^HuggingFace card|^training_|^my[-_]lora|^ComfyUI \d+$|^my_first_lora/i.test(title) ? title : model.name
  return source.replace(/\.(safetensors|ckpt|gguf|json|pt|pth|bin)$/i, '')
    .replace(/[_|]+/g, ' ').replace(/\s+/g, ' ').trim()
}

/** Shared display-only copy for library cards and Studio dropdown/help.
 * Never changes IDs, filenames, routing, compatibility or engine selection.
 * Unknown architectures remain unknown; names alone do not prove an effect.
 */
export function modelPresentation(model: ModelPresentationInput): ModelPresentation {
  const technicalName = model.name
  const name = model.name.toLowerCase()
  const dependency = model.role === 'dependency'
    || /(^|[_\s-])(vae|clip|umt5|sam2|sam3|seedvr\d*|controlnet)([._\s-]|$)/i.test(name)
    || /(^|[_\s-])tae(sd|sdxl|f1)([._\s-]|$)|qwen3?vl/i.test(name)
  const workflow = model.role === 'workflow' || model.kind === 'Workflow'
  const lora = !dependency && !workflow && (/lora/i.test(model.kind || '') || /lora/.test(name))
  const family = model.modelFamily || 'unknown'
  const base = model.base?.trim() || 'the exact compatible base model'
  const label = model.own?.label || labels[model.name] || readableName(model)
  let category = 'Unverified model'
  let purpose = 'This file is installed, but its model architecture and intended output have not been verified.'
  let steps: [string, string, string] = ['Check the author’s model card for its architecture.', 'Install the matching runner, nodes and required files.', 'Validate its workflow before attempting generation.']
  let analogy = 'Its job is not confirmed. Do not assume this is an image or video generator.'
  let requirement = 'Architecture and local workflow need verification.'

  if (dependency) {
    category = 'Support file · not a generator'
    purpose = /(^|[_\s-])vae([._\s-]|$)|(^|[_\s-])tae(sd|sdxl|f1)([._\s-]|$)/i.test(name)
      ? 'Converts between a workflow’s compressed internal representation and image, video or audio data. It does not create a finished result on its own.'
      : /sam2|sam3/i.test(name) ? 'Helps a workflow select or separate parts of an image or video. It is not a prompt-to-image generator.'
      : /seedvr/i.test(name) ? 'Restores or upscales existing media inside a matching workflow; it is not the Seedance video generator.'
      : /controlnet/i.test(name) ? 'Supplies extra guidance to a compatible generation workflow. It needs the main model and matching control inputs.'
      : /clip|umt5|qwen3?vl/i.test(name) ? 'Provides text or visual understanding inside a matching workflow. It is not the model that renders a finished image or video.'
      : 'A component used by another model’s workflow; it does not generate finished media on its own.'
    steps = ['Choose the main model and its author’s workflow.', 'Put this component in the loader specified by that workflow.', 'Provide the main model’s inputs and run the complete workflow.']
    analogy = 'Like a part inside a camera, not the camera itself.'
    requirement = 'Needs a main model and a workflow that explicitly uses this file.'
  } else if (workflow) {
    category = 'Workflow · a recipe, not a model'
    purpose = 'A saved set of ComfyUI steps that connects model files and processing nodes. This document contains no model weights.'
    steps = ['Import this exact JSON into ComfyUI.', 'Resolve missing nodes and choose the model files it requires.', 'Supply its requested prompts and references, then queue the workflow.']
    analogy = 'Like a recipe: you still need the ingredients (models) and equipment (nodes).'
    requirement = 'Needs every model and node listed in the workflow; a saved recipe is not proof it runs.'
  } else if (lora) {
    category = `${family === 'video' ? 'Video' : family === 'image' ? 'Image' : 'Model'} add-on · LoRA`
    purpose = model.own?.purpose || `Modifies a compatible ${family === 'video' ? 'video' : family === 'image' ? 'image' : 'base'} model’s style, subject or behavior. Its exact effect is not verified unless documented below.`
    steps = [`Load ${base} in its matching workflow.`, 'Apply this LoRA using the author’s strength and trigger instructions.', `Describe the result${family === 'video' ? ' and supply the reference inputs required by the workflow' : ''}, then run the base model with the add-on.`]
    analogy = 'Like a lens or filter on a camera: an add-on needs the camera (base model).'
    requirement = `Needs ${base}${model.baseCkpt ? `; locally paired with ${model.baseCkpt}` : ''}. A LoRA is never a standalone generator.`
  } else if (family === 'image') {
    category = 'Image generator'
    purpose = 'Creates still images using a prompt and a compatible image-generation workflow. Reference-image editing requires explicit support in that workflow.'
    steps = ['Load this model in its compatible image workflow.', 'Describe the scene; add a reference only if the workflow supports it.', 'Run the workflow and save the resulting image.']
    analogy = 'Image generator, same job as Nano Banana, not that model.'
    requirement = 'Needs a compatible image workflow and its required encoders / VAE.'
  } else if (family === 'video') {
    category = 'Video generator'
    purpose = 'Creates video using its own compatible video workflow. The required prompts, frames or reference clips depend on the exact model variant.'
    steps = ['Load the exact model variant in its author’s video workflow.', 'Provide its requested prompt, frames or reference clip; set clip length.', 'Run the full workflow and save the resulting video.']
    analogy = 'Video generator, same job as Seedance, not the same engine.'
    requirement = 'Needs its own video workflow; simply loading weights does not produce a clip.'
  } else if (family === 'music') {
    category = 'Song generator'
    purpose = 'Creates songs from lyrics and musical-style instructions using a compatible local music runner.'
    steps = ['Open the model’s compatible music runner.', 'Enter lyrics and describe the musical style.', 'Generate a song and save the audio.']
    analogy = 'Like a song-making instrument, not a photo or video generator.'
    requirement = 'Needs its own music runner; a ComfyUI image workflow cannot run it.'
  } else if (family === 'language') {
    category = 'Text / coding assistant'
    purpose = 'Produces text responses from instructions in a compatible language-model runner. Image or audio understanding, if supported, does not make it a media generator.'
    steps = ['Load this exact model in its compatible text-model runner.', 'Ask a question or provide a writing / coding task.', 'Review and use the text response.']
    analogy = 'Like a writing or coding assistant, not a camera or video engine.'
    requirement = 'Needs a compatible language-model runner and sufficient memory.'
  }

  const description = model.description?.trim()
  const usefulDescription = description && !/metadata has not been verified|no description available|architecture-specific runner|installed locally|^Local video workflow/i.test(description)
  if (!dependency && !workflow && !model.own?.purpose && usefulDescription) {
    purpose = lora ? `Add-on for ${base}; cannot run by itself. ${description}` : `${purpose} ${description}`
  }
  const canUse = model.compatible === true && !dependency
  // Never a vague 'Setup needed': a non-runnable card is either part of an engine or plainly not usable here.
  const actionLabel = !canUse ? (model.partOf ? `Part of ${model.partOf}` : (dependency || workflow) ? 'Used in workflows' : 'Not usable on this PC')
    : model.action === 'load' || model.action === 'lora-load' || workflow ? 'Open workflow' : 'Open Studio'
  return { label, technicalName, category, purpose, steps, analogy, requirement,
    isStandalone: !dependency && !workflow && !lora && family !== 'unknown', requiresBase: lora, canUse, actionLabel }
}

/** One provenance view model for library and pickers. Never infer uploader from creator. */
export function modelProvenance(model: { previewProvenance?: ModelPreviewProvenance; previewMedia?: ModelPreviewMedia[]; previewSource?: string }) {
  const p = model.previewProvenance, media = model.previewMedia?.[0]
  const safeSource = (value?: string) => {
    try { const u = new URL(value || ''); return u.protocol === 'https:' && u.hostname === 'civitai.com' && !u.username && !u.password ? u.href : undefined } catch { return undefined }
  }
  return {
    creator: p?.creator?.username || 'Unknown', uploader: media?.uploader?.username || 'Unknown',
    sourceUrl: safeSource(p?.sourceUrl),
    identity: p ? `Model ${p.modelId ?? 'unknown'} · version ${p.versionId ?? 'unknown'}` : 'Exact model/version unavailable',
    verification: p?.schemaVersion === 2 ? 'Exact SHA256 · official gallery' : p ? 'Legacy cache · attribution incomplete' : model.previewSource || 'Exact-source preview unavailable',
    rating: media?.rating?.level === 'safe' ? 'Safe · PG' : p?.schemaVersion === 1 ? 'Legacy PG · not refreshed' : 'Safe rating not verified',
    cache: p?.stale ? 'Stale cache' : p ? 'Cached locally' : 'No verified Civitai cache',
    checked: p?.fetchedAt || 'Not recorded', sha256: p?.sha256,
  }
}

export function friendlyModelLabel(model: ModelPresentationInput): string {
  const presentation = modelPresentation(model)
  return `${presentation.label} · ${presentation.category}`
}

/** The one text match for the model files list. Library > Models filters with it and the Home bar
 *  counts with it, so the count Home shows is the number of cards Models opens on. */
export function modelMatchesSearch(model: ModelPresentationInput, query: string): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  const p = modelPresentation(model)
  return `${model.name} ${model.description || ''} ${model.kind || ''} ${model.path || ''} ${p.label} ${p.category} ${p.purpose}`.toLowerCase().includes(q)
}
