import { getPublicPageRequest, type PublicPageRequest } from '~/utils/public-page-request'

export const usePublicPageRequest = () => {
  const route = useRoute();
  const locale = useState<string>('public-locale', () => 'en')
  const sourceLocale = useState<string | null>('public-source-locale', () => null)

  return computed<PublicPageRequest>(() => {
    const effectivePath = route.path
    const explicitLocale = typeof route.params.locale === 'string'
      ? route.params.locale
      : locale.value !== sourceLocale.value && (effectivePath === `/${locale.value}` || effectivePath.startsWith(`/${locale.value}/`))
        ? locale.value
        : null
    const localePath = explicitLocale
      ? {
          localeSegment: explicitLocale,
          sourcePath: effectivePath.slice(explicitLocale.length + 1) || '/',
          publicPath: effectivePath,
        }
      : { localeSegment: null, sourcePath: effectivePath, publicPath: effectivePath }
    const request = getPublicPageRequest(localePath.sourcePath)
    return {
      ...request,
      locale: localePath.localeSegment,
    }
  });
};

// Each field is percent-encoded and joined with "~" (not a valid URI-component
// character) so a hyphen inside a slug/locale can't be mistaken for a field
// separator and collide two otherwise-distinct param combinations.
// encodeURIComponent doesn't escape "~", so we replace it explicitly to avoid
// delimiter collisions.
const encodeKeyField = (value: string | null | undefined): string =>
  encodeURIComponent(value ?? "").replace(/~/g, '%7E');

export const usePublicPageKey = (
  organizationId: string,
  params: PublicPageRequest,
) =>
  [
    'page',
    encodeKeyField(organizationId),
    encodeKeyField(params.page),
    encodeKeyField(params.location),
    encodeKeyField([...params.datasets].sort().join(',')),
    encodeKeyField(params.blogSlug),
    encodeKeyField(params.locale),
  ].join("~");

export const buildPublicPageUrl = (
  params: PublicPageRequest,
) => {
  const qs = new URLSearchParams();
  if (params.page) qs.set("page", params.page);
  if (params.location) qs.set("location", params.location);
  if (params.datasets.length) qs.set("datasets", [...params.datasets].sort().join(','));
  if (params.blogSlug) qs.set("blogSlug", params.blogSlug);
  if (params.locale) qs.set('locale', params.locale)
  const q = qs.toString();
  return `/api/public/page${q ? `?${q}` : ""}`;
};
