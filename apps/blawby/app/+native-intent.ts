// Stripe and Airbnb return to these addresses to end an auth session that WebBrowser is waiting on. Android also hands the address to the app,
// so the router lets it go instead of opening it as a screen.
const sessionReturns = ['blawby://billing/', 'krabiclaw://airbnb/callback']

export function redirectSystemPath({ path, initial }: { path: string; initial: boolean }) {
  if (!sessionReturns.some(address => path.startsWith(address))) return path
  return initial ? '/' : null
}
