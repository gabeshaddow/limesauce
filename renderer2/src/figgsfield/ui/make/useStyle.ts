// A picture style and the model under it. The picked model is the style itself while one is on; its setting `baseModel`
// names the model it runs on. Rules in lib/studioStyles.
import { useEffect, useState } from "react";
import { fitsOn, moveStyle, styleBaseFile, styleFields } from "../../../lib/studioStyles";
import { unpinLook } from "../../../lib/remix";
import { useDials, usePick } from "../../core/choices";
import type { Dial, StudioModel } from "../../core/kinds";
import { firstModel, useModelList } from "../../core/models";

export interface StyleChoice {
  /** The style that is on. Null when none is, or for videos. */
  style: StudioModel | null;
  /** The plain model under it (the model itself without a style). */
  base: StudioModel;
  /** What the pills should show: the style's fields on this base. */
  dials: Record<string, Dial>;
  /** Null takes the style off. */
  pick(style: StudioModel | null, on: StudioModel | undefined): void;
  /** Picks a model, and keeps a style that works on it. */
  pickModel(model: StudioModel): void;
  /** "" or what happened to the style or the model because of the last pick. */
  note: string;
}

export function useStyle(model: StudioModel): StyleChoice {
  const list = useModelList((s) => s.list);
  const saved = useDials((s) => s.byModel);
  const [said, setSaid] = useState({ pair: "", text: "" });

  /** The model a style runs on: with the person's own choice, or its usual one without. */
  const under = (style: StudioModel, values?: Record<string, unknown>) => {
    const file = styleBaseFile(style, values);
    return file ? list.find((m) => m.surface === "image" && !m.isLora && m.file === file) : undefined;
  };
  const style = model.surface === "image" && model.isLora ? model : null;
  const base = (style && under(style, saved[style.id])) ?? model;
  const dials = style ? styleFields(style, base, under(style)) : model.settings;

  // A note is about one pair of model and base. When the pair changes for another reason it goes, and does not come back.
  const pair = `${model.id}|${base.id}`;
  useEffect(() => setSaid((s) => (s.text && s.pair !== pair ? { pair: "", text: "" } : s)), [pair]);

  const put = (next: StudioModel, on: StudioModel) => {
    const { set, clear } = moveStyle(next, under(next, saved[next.id]), on, under(next));
    // A remix's own values would win over the ones that belong to the new model.
    unpinLook(next.id, [...Object.keys(set), ...clear]);
    if (clear.length) useDials.getState().forget(next.id, clear);
    if (Object.keys(set).length) useDials.getState().keep(next.id, set);
    usePick.getState().pickModel(next.id);
  };
  const say = (next: StudioModel, on: StudioModel, text: string) => setSaid({ pair: `${next.id}|${on.id}`, text });

  return {
    style,
    base,
    dials,
    note: said.pair === pair ? said.text : "",
    pick(next, on) {
      if (!next) {
        const plain = on && !on.isLora ? on : base.isLora ? firstModel("image") : base;
        if (!plain) return;
        usePick.getState().pickModel(plain.id);
        return say(plain, plain, "");
      }
      const target = on ?? under(next);
      if (!target) return usePick.getState().pickModel(next.id);
      put(next, target);
      say(next, target, target.id === base.id ? "" : `${next.label} needs ${target.label}, so your model changed to that.`);
    },
    pickModel(next) {
      if (style && !next.isLora && fitsOn(style, next.file)) {
        put(style, next);
        return say(style, next, "");
      }
      usePick.getState().pickModel(next.id);
      say(next, next, style && next.surface === "image" ? `${style.label} does not work with ${next.label}, so the style is off.` : "");
    },
  };
}
