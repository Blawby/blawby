import { Redirect, useLocalSearchParams } from 'expo-router'
import { authClient } from '../../src/auth'
import SignIn from '../sign-in'

/** An invitation email's link: the invitation opens once its reader is signed in, signing in here first when they are not. */
export default function AcceptInvitation() {
  const { invitation_id } = useLocalSearchParams<{ invitation_id: string }>()
  const session = authClient.useSession()
  if (!session.data) return <SignIn returnTo={`/accept-invitation/${encodeURIComponent(invitation_id)}`} />
  return <Redirect href={`/dashboard/account/invitations/${encodeURIComponent(invitation_id)}`} />
}
