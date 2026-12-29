'use strict';
// What went wrong in the picture engine, in plain words with a next step that works.
// The engine's own text names nodes, tensors and files. It stays in the saved record (repair of old runs reads it
// there) and under "What the engine said"; this is only what the pages show. Unknown text is shown as it is.

const RULES = [
  [/out of memory|OutOfMemory|Allocation on device|CUDA error: out|not enough (?:memory|vram)|DefaultCPUAllocator|\bOOM\b/i,
    'The graphics card ran out of memory. Close games and other heavy programs, pick a smaller size or a shorter video, then try again.'],
  [/No space left|Errno 28|ENOSPC|There is not enough space on the disk/i,
    'The disk is full, so the result could not be saved. Free up some space, then try again.'],
  [/^Stalled:/, 'This is stuck, so the page stopped waiting. If it still finishes, it shows up in History. If not, open Activity, Is it working?, and restart the picture engine.'],
  [/no longer has this run|was interrupted in ComfyUI/i, 'The picture engine was stopped or restarted before this was finished. Try again.'],
  [/has not answered for/i, 'The picture engine stopped answering. Open Activity, Is it working?, restart it and try again.'],
  [/fetch failed|ECONNREFUSED|ECONNRESET|socket hang up|operation was aborted|TimeoutError/i, 'The picture engine is not answering. It may still be starting. Wait a minute and try again, or restart it in Activity, Is it working?'],
  [/size mismatch|shapes cannot be multiplied|Sizes of tensors must match|expected input.*to have \d+ channels|Error\(s\) in loading state_dict|Could not detect model type/i,
    'These parts do not fit together. A style made for another kind of model gives this. Take the style off, or pick another model.'],
  [/HeaderTooLarge|InvalidHeader|MetadataIncompleteBuffer|incomplete metadata|PytorchStreamReader|unpickl|invalid load key|corrupt/i,
    'The model file is damaged or did not finish downloading. Delete it on the Models page and download it again.'],
  [/No such file|FileNotFoundError|value not in list|value_not_in_list|does not exist/i,
    'The picture engine cannot find one of the files it needs. Open Models and check that this model is still there and complete.'],
  [/No module named|ImportError|ModuleNotFoundError|has no node type|node type .* not found|missing_node_type/i,
    'The picture engine is missing a part that this model needs. It may be too old: update it, then try again, or pick another model.'],
  [/cannot identify image file|UnidentifiedImageError|Invalid data found when processing input/i, 'The attached file could not be read. Remove it and pick another picture or video.'],
  [/finished but returned no (?:output media|audio output)|The engine finished with no media/i, 'It finished without a result. Try again, or pick another model.'],
];

/** The words for a page. `text` is what was thrown or saved. */
function plainEngineError(text) {
  const raw = String(text == null ? '' : text).trim();
  if (!raw || raw === 'Cancelled.') return raw;
  // Sentences this app wrote for people, with the engine's words after "Details:", keep their first part.
  const own = /^(The picture engine (?:cannot use these choices|did not accept this)[^]*?) Details: /.exec(raw);
  const hit = RULES.find(([re]) => re.test(raw));
  if (hit) return hit[1];
  if (own) return own[1];
  if (/^Generation error: /.test(raw)) return 'The picture engine stopped with an error. Try again. If it keeps happening, put the settings back to normal or pick another model.';
  return raw;
}
/** { error, errorDetail } for a page: the plain words, and the engine's own when they are different. */
function forPage(text) {
  const raw = String(text == null ? '' : text), error = plainEngineError(raw);
  return error === raw ? { error: raw } : { error, errorDetail: raw.slice(0, 900) };
}
module.exports = { plainEngineError, forPage };
