import withNuxt from '@nuxt/eslint-config'

const reportedCatch = {
  selector: "CatchClause > BlockStatement[body.length=1]:not(:has(ThrowStatement)):not(:has(ReturnStatement)):has(ExpressionStatement > CallExpression[callee.object.name='console'])",
  message: 'This catch logs the failure and continues, so nothing upstream learns of it. Throw, return an error status, or record the failure somewhere a caller reads.',
}

// React Native 0.88.1 uses Hermes V1 (hermes-v260318099.0.5). ListFormat,
// DisplayNames and Locale are supplied by the existing dashboard bootstrap.
// https://github.com/facebook/hermes/blob/hermes-v260318099.0.5/doc/IntlAPIs.md
const nativeIntl = [
  {
    selector: ":matches(MemberExpression[property.name=/^(formatRange|formatRangeToParts|formatToParts)$/], MemberExpression[computed=true][property.value=/^(formatRange|formatRangeToParts|formatToParts)$/])",
    message: 'Use the shared formatters for ranges and money. For Intl.DateTimeFormat parts, use dateTimeParts from utils/timezone.',
  },
  {
    selector: "MemberExpression[object.name='Intl']:matches([property.name=/^(RelativeTimeFormat|PluralRules|Segmenter|supportedValuesOf)$/], [computed=true][property.value=/^(RelativeTimeFormat|PluralRules|Segmenter|supportedValuesOf)$/])",
    message: 'This Intl API is unavailable in Hermes.',
  },
  {
    selector: ":matches(NewExpression, CallExpression)[callee.object.name='Intl'][callee.property.name='NumberFormat'] > ObjectExpression > Property:matches([key.name=/^(signDisplay|compactDisplay)$/], [key.value=/^(signDisplay|compactDisplay)$/], :matches([key.name='notation'], [key.value='notation'])[value.value=/^(compact|engineering)$/])",
    message: 'Hermes for iOS does not support this number formatting option.',
  },
  {
    selector: ":matches(NewExpression, CallExpression)[callee.object.name='Intl'][callee.property.name='DateTimeFormat'] > ObjectExpression > Property:matches([key.name=/^(numberingSystem|formatMatcher|dayPeriod|fractionalSecondDigits)$/], [key.value=/^(numberingSystem|formatMatcher|dayPeriod|fractionalSecondDigits)$/])",
    message: 'Hermes does not support this date formatting option on both iOS and Android.',
  },
]
const nativeIntlFiles = ['apps/{blawby,dashboard}/**/*.{js,mjs,ts,tsx}', '{shared,utils}/**/*.{js,mjs,ts,tsx}']
const nonNativeIntlFiles = ['**/*.web.{js,mjs,ts,tsx}', 'utils/timezone-options.ts']
const nativeIntlRules = ['error', reportedCatch, ...nativeIntl, {
  selector: ":matches(ImportDeclaration, ExportNamedDeclaration, ExportAllDeclaration)[source.value=/(^|\\/)timezone-options(\\.ts)?$/]",
  message: 'Time-zone enumeration belongs in the web and server code that authors picker choices.',
}]
const gregorianDate = {
  selector: ":matches(NewExpression, CallExpression)[callee.object.name='Intl']:matches([callee.property.name='DateTimeFormat'], [callee.computed=true][callee.property.value='DateTimeFormat']) > ObjectExpression > Property:matches([key.name=/^(year|dateStyle)$/], [key.value=/^(year|dateStyle)$/]), MemberExpression:matches([property.name='toLocaleDateString'], [computed=true][property.value='toLocaleDateString'])",
  message: 'Use dateTimeFormat from utils/timezone with calendar: gregory to display Gregorian dates on Hermes.',
}
const localizedUnit = {
  selector: ":matches(NewExpression, CallExpression)[callee.object.name='Intl'][callee.property.name='NumberFormat'] > ObjectExpression > Property:matches([key.name='style'], [key.value='style'])[value.value='unit']",
  message: 'Hermes does not format all localized units consistently on iOS and Android. Supply localized unit labels in the document.',
}

export default withNuxt(
  {
    ignores: [
      '.agents/',
      '**/.agents/',
      '.data/',
      '.tmp/',
      '**/.tmp/',
      '.worktrees/',
      '.nuxt/',
      '.output/',
      '.wrangler/',
      'dist/'
    ]
  },
  {
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-expressions': 'error',
      // No varsIgnorePattern. An unused variable or import is dead code, and
      // renaming it `_thing` must not be the way to stop hearing about it: that
      // escape was hiding a live fallback that let a location edit land on the
      // wrong location. Arguments and caught errors keep the escape, because a
      // signature you do not control still has to be written out in full.
      '@typescript-eslint/no-unused-vars': ['error', {
        argsIgnorePattern: '^_',
        caughtErrorsIgnorePattern: '^_',
        ignoreRestSiblings: true
      }],
      'import/first': 'off',
      'no-empty': 'error',
      // A catch that ends on a console call and neither throws nor returns is a
      // failure the caller is never told about. That is how a booking answered
      // 200 with the owner's email never sent, how disconnecting Google
      // Analytics reported success while the tracking script stayed live, and
      // how a Durable Object broadcast that reached nobody looked delivered.
      // There is no allowance for "transient" or "best effort": Cloudflare is not
      // the thing that fails here, our code is, and a log is not a report. If the
      // caller genuinely must continue, it has to say so in what it returns —
      // an error status, a failed result, a recorded delivery outcome — not by
      // writing the failure to a console nobody reads.
      'no-restricted-syntax': ['error', reportedCatch],
      'no-useless-escape': 'off',
      // Off because @typescript-eslint/no-unused-vars above replaces it. The base
      // rule cannot read type positions, so it reports the parameter names in
      // every interface's callback signatures — names that document the contract
      // and that nothing can "use", there being no implementation. Leaving both
      // on is what put `_` prefixes on those names across the composables.
      'no-unused-vars': 'off',
      'nuxt/prefer-import-meta': 'off',
      'prefer-const': 'error',
      'vue/attributes-order': 'off',
      'vue/first-attribute-linebreak': 'off',
      'vue/html-self-closing': 'off',
      'vue/no-multiple-template-root': 'off',
      'vue/no-template-shadow': 'off',
      'vue/no-v-html': 'error',
      'vue/no-v-text-v-html-on-component': 'error',
      'vue/require-default-prop': 'off'
    }
  },
  {
    files: ['apps/blawby/src/fonts.web.ts', 'apps/dashboard/src/catalog/Pin.web.tsx'],
    rules: {
      // The browser's fonts and the map's stylesheet are Metro assets, registered by requiring them.
      '@typescript-eslint/no-require-imports': ['error', { allow: [String.raw`\.woff2$`, String.raw`\.css$`] }]
    }
  },
  {
    files: ['apps/dashboard/src/calendar/ReservationBar.tsx'],
    rules: {
      // The reservation bar registers its bundled channel marks with Metro.
      '@typescript-eslint/no-require-imports': ['error', { allow: [String.raw`^\.\.?/.*\.png$`] }]
    }
  },
  {
    files: [
      'components/**/*.{js,mjs,ts,vue}',
      'composables/**/*.{js,mjs,ts}',
      'config/**/*.{js,mjs,ts}',
      'layouts/**/*.{js,mjs,ts,vue}',
      'lib/**/*.{js,mjs,ts}',
      'middleware/**/*.{js,mjs,ts}',
      'pages/**/*.{js,mjs,ts,vue}',
      'plugins/**/*.{js,mjs,ts}',
      'server/**/*.{js,mjs,ts}',
      'shared/**/*.{js,mjs,ts}',
      'types/**/*.{js,mjs,ts}',
      'utils/**/*.{js,mjs,ts}'
    ],
    rules: {
      'no-restricted-imports': ['error', {
        patterns: [{
          group: ['**/config/development-auth-fixtures', '**/config/development-auth-fixtures.*'],
          message: 'Development auth fixtures belong to scripts and tests; production code must use Better Auth runtime contracts.'
        }]
      }]
    }
  },
  {
    files: nativeIntlFiles,
    // The All Homes month picker is owned by PR #2804.
    ignores: [...nonNativeIntlFiles, 'apps/dashboard/src/calendar/AllHomesScreen.tsx'],
    rules: {
      'no-restricted-syntax': [...nativeIntlRules, gregorianDate],
    },
  },
  {
    files: nativeIntlFiles,
    // These modules author localized booking policy text for the server and public website.
    ignores: [...nonNativeIntlFiles, 'shared/availability-settings.ts', 'shared/lodging-booking.ts', 'apps/dashboard/src/calendar/AllHomesScreen.tsx'],
    rules: {
      'no-restricted-syntax': [...nativeIntlRules, gregorianDate, localizedUnit],
    },
  },
  {
    files: ['apps/dashboard/src/calendar/AllHomesScreen.tsx'],
    rules: {
      'no-restricted-syntax': [...nativeIntlRules, localizedUnit],
    },
  },
  {
    files: ['apps/dashboard/src/**/*.{ts,tsx}', 'apps/blawby/{app,src}/**/*.{ts,tsx}'],
    ignores: ['apps/dashboard/src/Typography{,.web}.tsx'],
    rules: {
      'no-restricted-imports': ['error', {
        paths: [{
          name: 'react-native',
          importNames: ['Text', 'TextInput', 'Button'],
          message: 'Use the dashboard typography primitives or the shared form controls.'
        }]
      }]
    }
  }
)
