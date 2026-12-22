// lucide-react types only its index; each icon's own file (pictures.web.ts) exports that icon as its default.
declare module 'lucide-react/dist/esm/icons/*.js' {
  const icon: import('lucide-react').LucideIcon
  export default icon
}
declare module 'lucide-react/dist/esm/createLucideIcon.js' {
  export { createLucideIcon as default } from 'lucide-react'
}
