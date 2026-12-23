import { createLucideIcon } from 'lucide-react-native'
import { AIRBNB_MARK, DIRECT_MARK } from '../../../shared/stay-channels'
export { ArrowDown, ArrowRight, ArrowUp, Check, ChevronDown, ChevronLeft, ChevronsLeft, ChevronsRight, CircleAlert, CircleMinus, Clock, Ellipsis, ImageIcon, ImagePlus, Images, List, MapPin, Minus, Navigation, Play, Settings, SlidersHorizontal, Trash2, TriangleAlert, Users } from 'lucide-react-native'
/** Filled, not stroked: they are drawn with `fill` and no stroke width. */
export const AirbnbMark = createLucideIcon('airbnb-mark', [['path', { d: AIRBNB_MARK, key: 'mark' }]])
export const DirectMark = createLucideIcon('direct-mark', [['path', { d: DIRECT_MARK, key: 'mark' }]])
