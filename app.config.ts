/*
  Every text field shares one shape: an 8px radius (not `rounded-lg`, which
  base.css sets to the public shell's 9px), the 3:1 field edge
  (`--kc-field-border`) rather than the decorative border, the page's own
  background, and a 2px focus ring in the text colour. `lg` is 44px with 16px
  text at every width — Nuxt UI drops an unfixed `lg` field to 14px from `md`.
*/
const field = {
  slots: { base: 'rounded-[8px]', content: 'z-10' },
  variants: {
    variant: { outline: 'bg-default ring-(color:--kc-field-border)' },
    size: { lg: { base: 'py-3 text-base/5' } }
  },
  compoundVariants: [
    { color: 'neutral', variant: 'outline', class: 'focus-visible:outline-0 focus-visible:ring-2 focus-visible:ring-(color:--ui-text-highlighted)' },
    { size: 'lg', class: 'md:text-base/5' }
  ],
  defaultVariants: { size: 'lg', color: 'neutral', variant: 'outline' }
}

export default defineAppConfig({
  ui: {
    colors: {
      primary: 'coral',
      secondary: 'teal',
      success: 'emerald',
      info: 'blue',
      warning: 'amber',
      error: 'red',
      neutral: 'zinc'
    },
    // No default icon. A person glyph on every avatar made a business whose
    // mark is missing look like a person. The glyph is a statement about the
    // subject, so the surface that knows the subject states it.
    avatar: {
      defaultVariants: {
        color: 'neutral'
      }
    },
    inputNumber: field,
    selectMenu: field,
    button: {
      slots: { base: 'rounded-[8px] disabled:opacity-50 aria-disabled:opacity-50' },
      variants: {
        size: {
          lg: { base: 'text-base' },
          // The commit bar's Save: 48px, Airbnb's measured height.
          xl: { base: 'h-12 px-6 text-base' }
        }
      },
      compoundVariants: [
        { color: 'neutral', variant: ['outline', 'soft', 'subtle', 'ghost', 'link'], class: { base: 'text-highlighted hover:text-highlighted active:text-highlighted disabled:text-muted aria-disabled:text-muted' } }
      ],
      defaultVariants: { size: 'lg', color: 'neutral' }
    },
    // A yes/no setting. Black when on, as Airbnb's toggle is; off is the 3:1
    // field edge, because Nuxt UI's off track vanishes on the cream page.
    switch: {
      slots: { base: 'data-[state=unchecked]:bg-(color:--kc-field-border)' },
      defaultVariants: { size: 'lg', color: 'neutral' }
    },
    // A selected option card is ringed in the text colour.
    radioGroup: {
      slots: {
        label: 'text-base font-medium text-highlighted',
        description: 'text-sm text-muted'
      },
      variants: {
        variant: {
          card: { item: 'w-full rounded-xl border-default has-data-[state=checked]:ring-2 has-data-[state=checked]:ring-inset has-data-[state=checked]:ring-(color:--ui-text-highlighted)' }
        }
      },
      compoundVariants: [
        { variant: 'card', class: { item: 'p-5 has-data-[state=checked]:border-transparent has-data-[state=checked]:bg-transparent' } },
        { indicator: 'hidden', class: { icon: 'size-8 text-highlighted' } }
      ],
      defaultVariants: { size: 'lg', color: 'neutral' }
    },
    // A label is the 16px line a row reads; anything under it is 14px muted.
    formField: {
      slots: {
        label: 'text-base font-medium text-highlighted',
        description: 'text-sm text-muted',
        help: 'text-sm text-muted'
      }
    },
    card: {
      slots: { root: 'rounded-2xl', body: 'p-6 sm:p-6' }
    },
    icons: {
      menu: 'i-lucide-menu'
    },
    input: field,
    textarea: field,
    select: field
  }
})
