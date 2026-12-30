import { platformText } from './platform-locales'

const featureIcons = {
  AcademicCapIcon: 'i-lucide-graduation-cap',
  ArrowTrendingUpIcon: 'i-lucide-trending-up',
  AdjustmentsHorizontalIcon: 'i-lucide-sliders-horizontal',
  BriefcaseIcon: 'i-lucide-briefcase',
  BuildingOffice2Icon: 'i-lucide-building-2',
  BuildingOfficeIcon: 'i-lucide-building',
  CalendarIcon: 'i-lucide-calendar',
  ChatBubbleBottomCenterTextIcon: 'i-lucide-message-square-text',
  ChatBubbleLeftRightIcon: 'i-lucide-messages-square',
  CheckIcon: 'i-lucide-check',
  ClipboardDocumentIcon: 'i-lucide-clipboard-list',
  ClipboardDocumentCheckIcon: 'i-lucide-clipboard-check',
  ClipboardDocumentListIcon: 'i-lucide-clipboard-list',
  CloudArrowUpIcon: 'i-lucide-cloud-upload',
  ComputerDesktopIcon: 'i-lucide-monitor',
  ClipboardIcon: 'i-lucide-clipboard',
  CurrencyDollarIcon: 'i-lucide-circle-dollar-sign',
  DocumentCheckIcon: 'i-lucide-file-check',
  DocumentTextIcon: 'i-lucide-file-text',
  ExclamationCircleIcon: 'i-lucide-circle-alert',
  ExclamationTriangleIcon: 'i-lucide-triangle-alert',
  HandshakeIcon: 'i-lucide-handshake',
  HeartIcon: 'i-lucide-heart',
  LockClosedIcon: 'i-lucide-lock',
  PowerIcon: 'i-lucide-power',
  ScaleIcon: 'i-lucide-scale',
  ShieldCheckIcon: 'i-lucide-shield-check',
  ShieldExclamationIcon: 'i-lucide-shield-alert',
  SparklesIcon: 'i-lucide-sparkles',
  StarIcon: 'i-lucide-star',
  UserGroupIcon: 'i-lucide-users',
  UserIcon: 'i-lucide-user',
  UsersIcon: 'i-lucide-users-round',
  WrenchIcon: 'i-lucide-wrench',
  XCircleIcon: 'i-lucide-circle-x',
} as const

export const tenantFeatureIconChoices = (locale: string) => Object.entries(featureIcons).map(([value, icon]) => ({ value, label: platformText(locale, `cms.feature_icons.${value}`), icon }))

export function tenantFeatureIcon(name: string | null | undefined) {
  return name && Object.hasOwn(featureIcons, name) ? featureIcons[name as keyof typeof featureIcons] : null
}
