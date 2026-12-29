// The LimeSauce logo: the lime mark, alone or with the wordmark. Every place the brand shows (rail, Welcome,
// About, Credits) reads this one component. The mark is the traced vector from brand/build-lime.cjs; at 24 px
// and under it switches to the simplified mark (no drip, thicker pith) so it stays readable.
// Wordmark: "Lime" in the logo's lime and "Sauce" in off-white on dark; on light, a deeper lime and near black
// (tokens --color-brand-lime and --color-brand-sauce). Set in Geist at weight 800 with tight tracking, the
// closest heavy geometric face the app ships.
import markUrl from '../../brand/limesauce/mark.svg?url'
import markSmallUrl from '../../brand/limesauce/mark-small.svg?url'

type Variant = 'mark' | 'lockup'

export function LimeMark({ size = 28, className = '' }: { size?: number; className?: string }) {
  return (
    <img src={size <= 24 ? markSmallUrl : markUrl} width={size} height={size} alt="" aria-hidden="true" draggable={false}
      data-brand-mark className={'shrink-0 select-none ' + className} style={{ filter: 'var(--brand-mark-edge, none)' }} />
  )
}

export function Wordmark({ size = 15, className = '' }: { size?: number; className?: string }) {
  return (
    <span data-brand-wordmark className={'whitespace-nowrap font-sans leading-none ' + className}
      style={{ fontSize: size, fontWeight: 800, letterSpacing: '-0.035em' }}>
      <span className="text-brand-lime">Lime</span><span className="text-brand-sauce">Sauce</span>
    </span>
  )
}

/** variant "mark": the lime only. "lockup": the lime, the wordmark and an optional line under it.
 *  size is the mark's height in px; the wordmark scales with it. */
export function LimeSauceLogo({ variant = 'lockup', size = 28, sub, className = '' }: { variant?: Variant; size?: number; sub?: string; className?: string }) {
  if (variant === 'mark') return <LimeMark size={size} className={className} />
  const word = Math.round(size * 0.54)
  return (
    <span data-brand-logo className={'inline-flex min-w-0 items-center ' + className} style={{ gap: Math.round(size * 0.32) }}>
      <LimeMark size={size} />
      <span className="min-w-0 leading-none">
        <span className="sr-only">LimeSauce</span>
        <span aria-hidden="true"><Wordmark size={word} /></span>
        {sub && <span className="mt-1 block truncate text-micro font-normal text-faint">{sub}</span>}
      </span>
    </span>
  )
}
