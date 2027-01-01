import { createElement } from 'react'
import type { LucideIcon, LucideProps } from 'lucide-react'
import ArrowLeftIcon from 'lucide-react/dist/esm/icons/arrow-left.js'
import BookmarkIcon from 'lucide-react/dist/esm/icons/bookmark.js'
import CalendarDaysIcon from 'lucide-react/dist/esm/icons/calendar-days.js'
import ChevronRightIcon from 'lucide-react/dist/esm/icons/chevron-right.js'
import CircleAlertIcon from 'lucide-react/dist/esm/icons/circle-alert.js'
import CircleCheckIcon from 'lucide-react/dist/esm/icons/circle-check.js'
import LanguagesIcon from 'lucide-react/dist/esm/icons/languages.js'
import LayoutGridIcon from 'lucide-react/dist/esm/icons/layout-grid.js'
import MenuIcon from 'lucide-react/dist/esm/icons/menu.js'
import MessageSquareIcon from 'lucide-react/dist/esm/icons/message-square.js'
import PlusIcon from 'lucide-react/dist/esm/icons/plus.js'
import SearchIcon from 'lucide-react/dist/esm/icons/search.js'
import XIcon from 'lucide-react/dist/esm/icons/x.js'
import MessagesSquareIcon from 'lucide-react/dist/esm/icons/messages-square.js'
import PencilIcon from 'lucide-react/dist/esm/icons/pencil.js'
import CreditCardIcon from 'lucide-react/dist/esm/icons/credit-card.js'
import CalendarCheckIcon from 'lucide-react/dist/esm/icons/calendar-check.js'
import BrushCleaningIcon from 'lucide-react/dist/esm/icons/brush-cleaning.js'
import StarIcon from 'lucide-react/dist/esm/icons/star.js'
import WrenchIcon from 'lucide-react/dist/esm/icons/wrench.js'
import ListChecksIcon from 'lucide-react/dist/esm/icons/list-checks.js'
import PackageIcon from 'lucide-react/dist/esm/icons/package.js'
import HouseIcon from 'lucide-react/dist/esm/icons/house.js'
import ScaleIcon from 'lucide-react/dist/esm/icons/scale.js'
import TicketIcon from 'lucide-react/dist/esm/icons/ticket.js'
import UtensilsIcon from 'lucide-react/dist/esm/icons/utensils.js'

/**
 * An icon coloured through CSS: its strokes draw in `currentColor` and its fill is a style, so a colour that is a custom property reaches them. The
 * icon is named when it is first drawn, so one no screen has shown has run none of its code.
 */
export const tinted = (icon: () => LucideIcon): LucideIcon => (({ color, fill, style, ...props }: LucideProps) =>
  createElement(icon(), { ...props, style: { ...(color && { color }), ...(fill && { fill }), ...style } })) as LucideIcon

export const ArrowLeft = tinted(() => ArrowLeftIcon)
export const Bookmark = tinted(() => BookmarkIcon)
export const CalendarDays = tinted(() => CalendarDaysIcon)
export const ChevronRight = tinted(() => ChevronRightIcon)
export const CircleAlert = tinted(() => CircleAlertIcon)
export const CircleCheck = tinted(() => CircleCheckIcon)
export const Languages = tinted(() => LanguagesIcon)
export const LayoutGrid = tinted(() => LayoutGridIcon)
export const Menu = tinted(() => MenuIcon)
export const MessageSquare = tinted(() => MessageSquareIcon)
export const Plus = tinted(() => PlusIcon)
export const Search = tinted(() => SearchIcon)
export const X = tinted(() => XIcon)
export const MessagesSquare = tinted(() => MessagesSquareIcon)
export const Pencil = tinted(() => PencilIcon)
export const CreditCard = tinted(() => CreditCardIcon)
export const CalendarCheck = tinted(() => CalendarCheckIcon)
export const BrushCleaning = tinted(() => BrushCleaningIcon)
export const Star = tinted(() => StarIcon)
export const Wrench = tinted(() => WrenchIcon)
export const ListChecks = tinted(() => ListChecksIcon)
export const Package = tinted(() => PackageIcon)
export const House = tinted(() => HouseIcon)
export const Scale = tinted(() => ScaleIcon)
export const Ticket = tinted(() => TicketIcon)
export const Utensils = tinted(() => UtensilsIcon)
