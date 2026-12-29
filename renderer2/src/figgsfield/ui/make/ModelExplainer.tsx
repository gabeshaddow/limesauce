/* What a model is and what a style or add-on is, at the top of both windows, and how new and how good a
   model is on its tile. The words say what the engine does (local-models.cjs generate):
   a picture runs one model and at most one style; a video runs one tile, and an add-on brings its model. */
import { AT_HOME, CHECKED_ON, ratingIsFresh } from "../../../lib/modelAge";
import type { ModelAge } from "../../../lib/modelAge";
import type { MakeKind } from "../../core/kinds";

import { Film, Image, Palette } from "lucide-react";

export function ModelExplainer({ kind: surface }: { kind: MakeKind }) {
  const video = surface === "video";
  return (
    <div className="fg-explain" role="note" data-model-explainer={surface}>
      <p>
        {video ? <Film size={16} /> : <Image size={16} />}
        <span>
          <strong>Model: the artist.</strong> It makes the whole {video ? "video" : "picture"}. You always use one.
        </span>
      </p>
      <p>
        <Palette size={16} />
        <span>
          {video ? (
            <>
              <strong>Add-on: an extra on top.</strong> You can use one, or none. Pick one and its model is picked for you.
            </>
          ) : (
            <>
              <strong>Style: a filter on top.</strong> You can use one, or none.
            </>
          )}
        </span>
      </p>
    </div>
  );
}

/** What the tags on the tiles mean. Gone when the ratings are too old to show. */
export function RatingNote() {
  if (!ratingIsFresh()) return null;
  return (
    <p className="fg-rating-note" data-rating-note>
      The tags say how good a model is now. {AT_HOME} Checked {new Date(CHECKED_ON).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" })}.
    </p>
  );
}

/** The tag and age on a tile. The reason is on the tile only where the side panel does not fit. */
export function TileAge({ age }: { age: ModelAge | null }) {
  if (!age) return null;
  return (
    <span className="fg-age" data-standing={age.standing}>
      {age.tag && <span className="fg-age-tag">{age.tag}</span>}
      <span className="fg-age-line">{age.line}</span>
      {age.ratedFor && <span className="fg-age-line">Rating is for {age.ratedFor}</span>}
      {age.tag && <span className="fg-age-why">{age.howGood}</span>}
    </span>
  );
}

/** The "How new" and "How good" rows of the side panel. */
export function AgeRows({ age }: { age: ModelAge | null }) {
  if (!age) return null;
  return (
    <>
      <dt>How new</dt>
      <dd data-how-new>
        {age.howNew}
        {age.newer && <span className="fg-age-more">There is a newer one: {age.newer}.</span>}
      </dd>
      <dt>How good</dt>
      <dd data-how-good>
        {age.tag && <strong>{age.tag}. </strong>}
        {age.howGood}
        {age.checked && (
          <span className="fg-age-more">
            {AT_HOME} {age.checked}.
          </span>
        )}
      </dd>
    </>
  );
}
