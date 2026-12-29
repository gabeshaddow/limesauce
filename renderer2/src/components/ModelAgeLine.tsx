import React from 'react'
import { AT_HOME, modelAge, type AgeInput } from '../lib/modelAge'

/** How new a picture or video model is and how good it is now, in one short line. The reason is in the tip. */
export function ModelAgeLine({ model, className = '' }: { model: AgeInput; className?: string }) {
  const age = modelAge(model)
  return <div className={`text-caption ${className}`} data-model-age={age.dateOf} title={`${age.howNew} ${age.howGood}`}>
    <p>{age.tag && <strong className="font-semibold">{age.tag} · </strong>}<span className="text-dim">{age.line}</span></p>
    {age.tag && <p className="text-dim">{age.ratedFor ? `Rating is for ${age.ratedFor}. ` : ''}{AT_HOME} {age.checked}.</p>}
  </div>
}
