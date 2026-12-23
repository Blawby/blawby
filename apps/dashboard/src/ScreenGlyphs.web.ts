import createLucideIcon from 'lucide-react/dist/esm/createLucideIcon.js'
import { AIRBNB_MARK, DIRECT_MARK } from '../../../shared/stay-channels'
import { tinted } from './Glyphs.web'
import ChevronDownIcon from 'lucide-react/dist/esm/icons/chevron-down.js'
import CheckIcon from 'lucide-react/dist/esm/icons/check.js'
import ArrowDownIcon from 'lucide-react/dist/esm/icons/arrow-down.js'
import ArrowRightIcon from 'lucide-react/dist/esm/icons/arrow-right.js'
import ArrowUpIcon from 'lucide-react/dist/esm/icons/arrow-up.js'
import ChevronLeftIcon from 'lucide-react/dist/esm/icons/chevron-left.js'
import ChevronsLeftIcon from 'lucide-react/dist/esm/icons/chevrons-left.js'
import ChevronsRightIcon from 'lucide-react/dist/esm/icons/chevrons-right.js'
import CircleMinusIcon from 'lucide-react/dist/esm/icons/circle-minus.js'
import ClockIcon from 'lucide-react/dist/esm/icons/clock.js'
import EllipsisIcon from 'lucide-react/dist/esm/icons/ellipsis.js'
import ImageIconIcon from 'lucide-react/dist/esm/icons/image.js'
import ImagePlusIcon from 'lucide-react/dist/esm/icons/image-plus.js'
import ImagesIcon from 'lucide-react/dist/esm/icons/images.js'
import ListIcon from 'lucide-react/dist/esm/icons/list.js'
import MapPinIcon from 'lucide-react/dist/esm/icons/map-pin.js'
import MinusIcon from 'lucide-react/dist/esm/icons/minus.js'
import NavigationIcon from 'lucide-react/dist/esm/icons/navigation.js'
import PlayIcon from 'lucide-react/dist/esm/icons/play.js'
import SettingsIcon from 'lucide-react/dist/esm/icons/settings.js'
import SlidersHorizontalIcon from 'lucide-react/dist/esm/icons/sliders-horizontal.js'
import Trash2Icon from 'lucide-react/dist/esm/icons/trash-2.js'
import CircleAlertIcon from 'lucide-react/dist/esm/icons/circle-alert.js'
import TriangleAlertIcon from 'lucide-react/dist/esm/icons/triangle-alert.js'
import UsersIcon from 'lucide-react/dist/esm/icons/users.js'

export const ArrowDown = tinted(() => ArrowDownIcon)
export const ArrowRight = tinted(() => ArrowRightIcon)
export const ArrowUp = tinted(() => ArrowUpIcon)
export const ChevronLeft = tinted(() => ChevronLeftIcon)
export const ChevronsLeft = tinted(() => ChevronsLeftIcon)
export const ChevronsRight = tinted(() => ChevronsRightIcon)
export const CircleMinus = tinted(() => CircleMinusIcon)
export const Clock = tinted(() => ClockIcon)
export const Ellipsis = tinted(() => EllipsisIcon)
export const ImageIcon = tinted(() => ImageIconIcon)
export const ImagePlus = tinted(() => ImagePlusIcon)
export const Images = tinted(() => ImagesIcon)
export const List = tinted(() => ListIcon)
export const MapPin = tinted(() => MapPinIcon)
export const Minus = tinted(() => MinusIcon)
export const Navigation = tinted(() => NavigationIcon)
export const Play = tinted(() => PlayIcon)
export const Settings = tinted(() => SettingsIcon)
export const SlidersHorizontal = tinted(() => SlidersHorizontalIcon)
export const Trash2 = tinted(() => Trash2Icon)
export const CircleAlert = tinted(() => CircleAlertIcon)
export const TriangleAlert = tinted(() => TriangleAlertIcon)
export const Users = tinted(() => UsersIcon)
const airbnbMark = createLucideIcon('airbnb-mark', [['path', { d: AIRBNB_MARK, key: 'mark' }]])
const directMark = createLucideIcon('direct-mark', [['path', { d: DIRECT_MARK, key: 'mark' }]])
/** Filled, not stroked: they are drawn with `fill` and no stroke width. */
export const AirbnbMark = tinted(() => airbnbMark)
export const Check = tinted(() => CheckIcon)
export const ChevronDown = tinted(() => ChevronDownIcon)
export const DirectMark = tinted(() => directMark)
