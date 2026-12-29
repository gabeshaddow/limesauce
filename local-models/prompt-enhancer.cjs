'use strict';
// Prompt maximizer: expands a short prompt with the local chat model picked in the top bar.
const fs = require('node:fs');
const path = require('node:path');
// The local llama.cpp router (:18434) requires a Bearer key; it lives in a local
// config file (written by setup, never hardcoded) so prompts can authenticate.
function llamaAuthHeaders() {
  try {
    const k = fs.readFileSync(path.join(__dirname, '..', 'config', 'llama-key.txt'), 'utf8').trim();
    return k ? { 'Authorization': 'Bearer ' + k } : {};
  } catch { return {}; }
}
// Same idea as Local_LLM_Prompt_Enhancer, built into Mission Control — no ComfyUI restart, no new installs.
async function maximizePrompt(prompt, kind) {
  try {
    const isVideo = kind === 'video';
    const sys = isVideo
      ? 'You are an expert prompt engineer for AI video generation models (Wan, Hailuo H3). Rewrite the user\'s prompt into ONE rich paragraph that maximizes video quality: keep the subject and intent exactly, then add concrete details for the subject and action, environment, lighting, color palette, camera angle and movement, motion, style, and quality. No quotes, no preamble, no markdown. Under 70 words. Output only the improved prompt.'
      : 'You are an expert prompt engineer for AI image generation models (SDXL, Flux). Rewrite the user\'s prompt into ONE rich paragraph that maximizes image quality: keep the subject and intent exactly, then add concrete details for subject, setting, lighting, color palette, composition, camera, style, and quality. No quotes, no preamble, no markdown. Under 60 words. Output only the improved prompt.';
    const text = String((await require('../yt-pack.cjs').createLocalLlm({ serverJson: require('../llm-route.cjs').SERVER_JSON, timeoutMs: 180000 })([{ role: 'user', content: sys + '\n\nDraft prompt: ' + prompt }], { maxTokens: 1200, temperature: 0.6 })).text).trim();
    if (!text) throw new Error('The chat model sent nothing back. Try again.');
    return { ok: true, text };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

module.exports = { llamaAuthHeaders, maximizePrompt };
