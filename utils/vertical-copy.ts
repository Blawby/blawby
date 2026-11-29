export type OrganizationVertical =
  | "restaurant"
  | "experience"
  | "service"
  | "lodging";

// The single canonical list of app-level verticals a tenant can be created
// or migrated with. This is the one place that enumerates every supported
// value — server/utils/organization-provisioning.ts's VALID_VERTICALS re-exports this
// rather than redeclaring its own array, and any UI vertical picker should
// import this (or ALL_VERTICALS) instead of hand-writing a local
// 'restaurant' | 'experience' union that silently omits new verticals.
export const ALL_VERTICALS: OrganizationVertical[] = ["restaurant", "experience", "service", "lodging"];

type LocaleCode = "en" | "th" | "ja" | "vi";

export type VerticalCopy = {
  assigneeLabel: string
  assigneeNoun: string
  ctaRoute: string
  contactSubtitle: string
  contactSubjectCatering: string
  reserveCta: string
  reservationPageKicker: string
  reservationRequestButton: string
  reservationWord: string
  reservationExploreLabel: string
  reservationExploreRoute: string
  experiencesPageTitle: string
  staysPageTitle: string
  locationGroupLine: (_count: number) => string
  otherLocationsHeading: string
  seoReservationDescription: (_name: string) => string
  viewMenuCta: string
  viewMenuRoute: string
  findUsKicker: string
  visitLocationCta: string
  guestReviewsLabel: string
  whatGuestsSayLabel: string
  openNowLabel: string
  closedLabel: string
  connectGoogleLocationsCta: string
  temporarilyUnavailableLabel: string
  viewExperienceCta: string
  guestsMaxLabel: string
  nameLabel: string
  dateLabel: string
  timeLabel: string
  selectTimeLabel: string
  guestsLabel: string
  specialRequestsLabel: string
  guestLabel: string
  guestsLabelPlural: string
  goodToKnowKicker: string
  locationLabel: string
  thankYouLabel: (_name: string) => string
  callUsLabel: (_phone: string) => string
  cancelLabel: (_word: string) => string
}

const registry: Record<LocaleCode, Partial<Record<OrganizationVertical, VerticalCopy>>> = {
  ja: {},
  vi: {},
  en: {
    restaurant: {
      assigneeLabel: "Host",
      assigneeNoun: "host",
      ctaRoute: "/reservations",
      contactSubtitle:
        "For a reservation or visit, head to your nearest location, for press, partnerships, catering or anything else, use the form below.",
      contactSubjectCatering: "Catering & events",
      reserveCta: "Reserve a table",
      reservationPageKicker: "Reservations",
      reservationRequestButton: "Request Reservation",
      reservationWord: "reservation",
      reservationExploreLabel: "View Menu",
      reservationExploreRoute: "/menu",
      experiencesPageTitle: "Experiences",
      staysPageTitle: "Places to stay",
      locationGroupLine: (_count: number) => {
        const count = _count
        return `${count} location${count === 1 ? "" : "s"}, one kitchen philosophy.`
      },
      otherLocationsHeading: "Sister rooms",
      seoReservationDescription: (_name: string) => `Reserve a table at ${_name}.`,
      viewMenuCta: "View Menu",
      viewMenuRoute: "/menu",
      findUsKicker: "Find us",
      visitLocationCta: "Visit this location →",
      guestReviewsLabel: "Guest reviews & ratings.",
      whatGuestsSayLabel: "What your guests say.",
      openNowLabel: "Open now",
      closedLabel: "Closed",
      connectGoogleLocationsCta: "Add locations from Google Maps",
      temporarilyUnavailableLabel: "Temporarily unavailable",
      viewExperienceCta: "View experience",
      guestsMaxLabel: "guests max",
      nameLabel: "Name",
      dateLabel: "Date",
      timeLabel: "Time",
      selectTimeLabel: "Select a time",
      guestsLabel: "Guests",
      specialRequestsLabel: "Special requests",
      guestLabel: "guest",
      guestsLabelPlural: "guests",
      goodToKnowKicker: "Good to know",
      locationLabel: "Location",
      thankYouLabel: (_name: string) => `Thank you, ${_name}!`,
      callUsLabel: (_phone: string) => `Call us: ${_phone}`,
      cancelLabel: (_word: string) => `Cancel ${_word}`,
    },
    experience: {
      assigneeLabel: "Host",
      assigneeNoun: "host",
      ctaRoute: "/experiences",
      contactSubtitle:
        "For booking a class or checking availability, head to your nearest studio, for press, partnerships, workshops or anything else, use the form below.",
      contactSubjectCatering: "Workshops & events",
      reserveCta: "Book a class",
      reservationPageKicker: "Bookings",
      reservationRequestButton: "Request Booking",
      reservationWord: "booking",
      reservationExploreLabel: "View Experiences",
      reservationExploreRoute: "/experiences",
      experiencesPageTitle: "Experiences",
      staysPageTitle: "Places to stay",
      locationGroupLine: (_count: number) => {
        const count = _count
        return `${count} location${count === 1 ? "" : "s"}, one hands-on experience.`
      },
      otherLocationsHeading: "Other spaces",
      seoReservationDescription: (_name: string) => `Book a class at ${_name}.`,
      viewMenuCta: "View Experiences",
      viewMenuRoute: "/experiences",
      findUsKicker: "Find us",
      visitLocationCta: "Visit this studio →",
      guestReviewsLabel: "Guest reviews & ratings.",
      whatGuestsSayLabel: "What your guests say.",
      openNowLabel: "Open now",
      closedLabel: "Closed",
      connectGoogleLocationsCta: "Add locations from Google Maps",
      temporarilyUnavailableLabel: "Temporarily unavailable",
      viewExperienceCta: "View experience",
      guestsMaxLabel: "guests max",
      nameLabel: "Name",
      dateLabel: "Date",
      timeLabel: "Time",
      selectTimeLabel: "Select a time",
      guestsLabel: "Guests",
      specialRequestsLabel: "Special requests",
      guestLabel: "guest",
      guestsLabelPlural: "guests",
      goodToKnowKicker: "Good to know",
      locationLabel: "Studio",
      thankYouLabel: (_name: string) => `Thank you, ${_name}!`,
      callUsLabel: (_phone: string) => `Call us: ${_phone}`,
      cancelLabel: (_word: string) => `Cancel ${_word}`,
    },
  },
  th: {
    restaurant: {
      assigneeLabel: "ผู้จัด",
      assigneeNoun: "ผู้จัด",
      ctaRoute: "/reservations",
      contactSubtitle:
        "สำหรับการจองหรือมาเยี่ยมชม ให้ไปที่สาขาใกล้คุณที่สุด หากเป็นเรื่องสื่อ พาร์ตเนอร์ งานจัดเลี้ยง หรือเรื่องอื่น ๆ ใช้แบบฟอร์มด้านล่างได้เลย",
      contactSubjectCatering: "งานจัดเลี้ยงและอีเวนต์",
      reserveCta: "จองโต๊ะ",
      reservationPageKicker: "การจอง",
      reservationRequestButton: "ขอจองโต๊ะ",
      reservationWord: "การจอง",
      reservationExploreLabel: "ดูเมนู",
      reservationExploreRoute: "/menu",
      experiencesPageTitle: "ประสบการณ์",
      staysPageTitle: "ที่พัก",
      locationGroupLine: (_count: number) => {
        const count = _count
        return `${count} สาขา ปรัชญาครัวเดียว`
      },
      otherLocationsHeading: "ห้องพี่น้อง",
      seoReservationDescription: (_name: string) => `จองโต๊ะที่ ${_name}`,
      viewMenuCta: "ดูเมนู",
      viewMenuRoute: "/menu",
      findUsKicker: "หาเรา",
      visitLocationCta: "เยี่ยมชมสาขานี้ →",
      guestReviewsLabel: "รีวิวและคะแนนจากแขก",
      whatGuestsSayLabel: "สิ่งที่แขกพูดถึง",
      openNowLabel: "เปิดอยู่",
      closedLabel: "ปิดแล้ว",
      connectGoogleLocationsCta: "เพิ่มสาขาจาก Google Maps",
      temporarilyUnavailableLabel: "ปิดให้บริการชั่วคราว",
      viewExperienceCta: "ดูประสบการณ์",
      guestsMaxLabel: "แขกสูงสุด",
      nameLabel: "ชื่อ",
      dateLabel: "วันที่",
      timeLabel: "เวลา",
      selectTimeLabel: "เลือกเวลา",
      guestsLabel: "จำนวนแขก",
      specialRequestsLabel: "คำขอพิเศษ",
      guestLabel: "แขก",
      guestsLabelPlural: "แขก",
      goodToKnowKicker: "ควรทราบ",
      locationLabel: "สาขา",
      thankYouLabel: (_name: string) => `ขอบคุณ ${_name}!`,
      callUsLabel: (_phone: string) => `โทรหาเรา: ${_phone}`,
      cancelLabel: (_word: string) => `ยกเลิก${_word}`,
    },
    experience: {
      assigneeLabel: "ผู้จัด",
      assigneeNoun: "ผู้จัด",
      ctaRoute: "/experiences",
      contactSubtitle:
        "สำหรับการจองคลาสหรือตรวจสอบคิว ให้ไปที่สตูดิโอใกล้คุณ หากเป็นเรื่องสื่อ พาร์ตเนอร์ เวิร์กช็อป หรือเรื่องอื่น ๆ ใช้แบบฟอร์มด้านล่างได้เลย",
      contactSubjectCatering: "เวิร์กช็อปและอีเวนต์",
      reserveCta: "จองคลาส",
      reservationPageKicker: "การจอง",
      reservationRequestButton: "ขอจอง",
      reservationWord: "การจอง",
      reservationExploreLabel: "ดูประสบการณ์",
      reservationExploreRoute: "/experiences",
      experiencesPageTitle: "ประสบการณ์",
      staysPageTitle: "ที่พัก",
      locationGroupLine: (_count: number) => {
        const count = _count
        return `${count} สาขา ประสบการณ์ลงมือทำแบบเดียวกัน`
      },
      otherLocationsHeading: "พื้นที่อื่น ๆ",
      seoReservationDescription: (_name: string) => `จองคลาสที่ ${_name}`,
      viewMenuCta: "ดูประสบการณ์",
      viewMenuRoute: "/experiences",
      findUsKicker: "หาเรา",
      visitLocationCta: "เยี่ยมชมสตูดิโอนี้ →",
      guestReviewsLabel: "รีวิวและคะแนนจากแขก",
      whatGuestsSayLabel: "สิ่งที่แขกพูดถึง",
      openNowLabel: "เปิดอยู่",
      closedLabel: "ปิดแล้ว",
      connectGoogleLocationsCta: "เพิ่มสาขาจาก Google Maps",
      temporarilyUnavailableLabel: "ปิดให้บริการชั่วคราว",
      viewExperienceCta: "ดูประสบการณ์",
      guestsMaxLabel: "แขกสูงสุด",
      nameLabel: "ชื่อ",
      dateLabel: "วันที่",
      timeLabel: "เวลา",
      selectTimeLabel: "เลือกเวลา",
      guestsLabel: "จำนวนแขก",
      specialRequestsLabel: "คำขอพิเศษ",
      guestLabel: "แขก",
      guestsLabelPlural: "แขก",
      goodToKnowKicker: "ควรทราบ",
      locationLabel: "สตูดิโอ",
      thankYouLabel: (_name: string) => `ขอบคุณ ${_name}!`,
      callUsLabel: (_phone: string) => `โทรหาเรา: ${_phone}`,
      cancelLabel: (_word: string) => `ยกเลิก${_word}`,
    },
  },
}

registry.en.service = {
  ...(registry.en.experience ?? registry.en.restaurant!),
  assigneeLabel: "Attorney",
  assigneeNoun: "attorney",
  ctaRoute: "",
  contactSubtitle:
    "For a consultation or practice area inquiry, use the form below or choose a direct contact option.",
  contactSubjectCatering: "Legal services",
  reserveCta: "",
  reservationPageKicker: "Consultations",
  reservationRequestButton: "Request Consultation",
  reservationWord: "consultation",
  reservationExploreLabel: "View Practice Areas",
  reservationExploreRoute: "/services",
  experiencesPageTitle: "Practice Areas",
  staysPageTitle: "Places to stay",
  locationGroupLine: (_count: number) => "Our offices",
  otherLocationsHeading: "Other office locations",
  seoReservationDescription: (_name: string) => `Request a consultation with ${_name}.`,
  viewMenuCta: "View Practice Areas",
  viewMenuRoute: "/services",
  findUsKicker: "Contact",
  visitLocationCta: "View office details",
  guestReviewsLabel: "Client reviews and ratings.",
  whatGuestsSayLabel: "What clients say.",
  openNowLabel: "Open now",
  closedLabel: "Closed",
  connectGoogleLocationsCta: "Add public office details from Google Maps",
  temporarilyUnavailableLabel: "Temporarily unavailable",
  viewExperienceCta: "View practice area",
  guestsMaxLabel: "clients max",
  specialRequestsLabel: "How can we help with your legal matter?",
  guestLabel: "client",
  guestsLabelPlural: "clients",
  guestsLabel: "Clients",
  goodToKnowKicker: "Good to know",
  locationLabel: "Office",
  callUsLabel: (_phone: string) => `Call: ${_phone}`,
}

registry.th.service = {
  ...registry.th.experience!,
  assigneeLabel: "ทนายความหรือทีมกฎหมาย",
  assigneeNoun: "ทนายความ",
  ctaRoute: "",
  contactSubtitle: "หากต้องการขอคำปรึกษาหรือสอบถามเกี่ยวกับบริการ ใช้แบบฟอร์มด้านล่างหรือเลือกช่องทางติดต่อโดยตรงได้เลย",
  contactSubjectCatering: "บริการ",
  reserveCta: "",
  reservationPageKicker: "การปรึกษา",
  reservationRequestButton: "ส่งคำขอปรึกษา",
  reservationWord: "การปรึกษา",
  reservationExploreLabel: "ดูบริการ",
  reservationExploreRoute: "/services",
  experiencesPageTitle: "บริการ",
  staysPageTitle: "ที่พัก",
  locationGroupLine: (_count: number) => `${_count} จุดให้บริการ ทีมเดียวกัน`,
  otherLocationsHeading: "พื้นที่ให้บริการอื่น ๆ",
  seoReservationDescription: (_name: string) => `ขอรับคำปรึกษากับ ${_name}`,
  viewMenuCta: "ดูบริการ",
  viewMenuRoute: "/services",
  findUsKicker: "ติดต่อ",
  visitLocationCta: "ดูข้อมูลติดต่อ",
  guestReviewsLabel: "รีวิวและคะแนนจากลูกค้า",
  whatGuestsSayLabel: "ลูกค้าพูดถึงเราอย่างไร",
  connectGoogleLocationsCta: "เพิ่มข้อมูลสำนักงานจาก Google Maps",
  viewExperienceCta: "ดูบริการ",
  guestsMaxLabel: "คนสูงสุด",
  specialRequestsLabel: "เราช่วยอะไรคุณได้บ้าง",
  guestLabel: "คน",
  guestsLabelPlural: "คน",
  guestsLabel: "จำนวนผู้รับคำปรึกษา",
  locationLabel: "สำนักงาน",
}

// Japanese has complete copy for every supported vertical. Shared wording is
// composed within Japanese; no English registry entry supplies Japanese text.
registry.ja.restaurant = {
  assigneeLabel: "ホスト",
  assigneeNoun: "ホスト",
  ctaRoute: "/reservations",
  contactSubtitle: "ご予約やご来店については最寄りの店舗ページをご確認ください。取材、提携、ケータリング、その他のお問い合わせは下記フォームをご利用ください。",
  contactSubjectCatering: "ケータリング・イベント",
  reserveCta: "席を予約する",
  reservationPageKicker: "ご予約",
  reservationRequestButton: "予約を申し込む",
  reservationWord: "予約",
  reservationExploreLabel: "メニューを見る",
  reservationExploreRoute: "/menu",
  experiencesPageTitle: "体験",
  staysPageTitle: "宿泊施設",
  locationGroupLine: (_count: number) => `${_count}店舗で、料理への同じ想いを。`,
  otherLocationsHeading: "姉妹店",
  seoReservationDescription: (_name: string) => `${_name}のお席をご予約いただけます。`,
  viewMenuCta: "メニューを見る",
  viewMenuRoute: "/menu",
  findUsKicker: "アクセス",
  visitLocationCta: "この店舗を見る →",
  guestReviewsLabel: "お客様のレビューと評価。",
  whatGuestsSayLabel: "お客様の声。",
  openNowLabel: "営業中",
  closedLabel: "営業時間外",
  connectGoogleLocationsCta: "Google マップから店舗を追加",
  temporarilyUnavailableLabel: "一時的にご利用いただけません",
  viewExperienceCta: "体験を見る",
  guestsMaxLabel: "名まで",
  nameLabel: "お名前",
  dateLabel: "日付",
  timeLabel: "時間",
  selectTimeLabel: "時間を選択",
  guestsLabel: "人数",
  specialRequestsLabel: "特別なご要望",
  guestLabel: "名",
  guestsLabelPlural: "名",
  goodToKnowKicker: "ご案内",
  locationLabel: "店舗",
  thankYouLabel: (_name: string) => `${_name}様、ありがとうございます。`,
  callUsLabel: (_phone: string) => `お電話：${_phone}`,
  cancelLabel: (_word: string) => `${_word}をキャンセル`,
}

registry.ja.experience = {
  ...registry.ja.restaurant,
  ctaRoute: "/experiences",
  contactSubtitle: "クラスのご予約や空き状況は最寄りのスタジオページをご確認ください。取材、提携、ワークショップ、その他のお問い合わせは下記フォームをご利用ください。",
  contactSubjectCatering: "ワークショップ・イベント",
  reserveCta: "クラスを予約する",
  reservationExploreLabel: "体験を見る",
  reservationExploreRoute: "/experiences",
  locationGroupLine: (_count: number) => `${_count}か所で、同じ体験を。`,
  otherLocationsHeading: "その他のスタジオ",
  seoReservationDescription: (_name: string) => `${_name}のクラスをご予約いただけます。`,
  viewMenuCta: "体験を見る",
  viewMenuRoute: "/experiences",
  visitLocationCta: "このスタジオを見る →",
  locationLabel: "スタジオ",
}

registry.ja.service = {
  ...registry.ja.experience,
  assigneeLabel: "弁護士または法務チーム",
  assigneeNoun: "弁護士",
  ctaRoute: "",
  contactSubtitle: "ご相談やサービスに関するご質問は、下記フォームまたは直接の連絡先からお問い合わせください。",
  contactSubjectCatering: "サービス",
  reserveCta: "",
  reservationPageKicker: "ご相談",
  reservationRequestButton: "相談を申し込む",
  reservationWord: "相談",
  reservationExploreLabel: "サービスを見る",
  reservationExploreRoute: "/services",
  experiencesPageTitle: "サービス",
  staysPageTitle: "宿泊施設",
  locationGroupLine: (_count: number) => `${_count}の拠点で、ひとつのチームが対応します。`,
  otherLocationsHeading: "その他の対応地域",
  seoReservationDescription: (_name: string) => `${_name}へのご相談をお申し込みいただけます。`,
  viewMenuCta: "サービスを見る",
  viewMenuRoute: "/services",
  findUsKicker: "お問い合わせ",
  visitLocationCta: "連絡先を見る",
  connectGoogleLocationsCta: "Google マップから事務所の情報を追加",
  viewExperienceCta: "サービスを見る",
  specialRequestsLabel: "ご相談内容",
  guestsLabel: "相談人数",
  locationLabel: "事務所",
}

// Vietnamese has complete copy for every supported vertical, composed the same
// way as Japanese: each vertical overrides the one before it.
registry.vi.restaurant = {
  assigneeLabel: "Người tổ chức",
  assigneeNoun: "người tổ chức",
  ctaRoute: "/reservations",
  contactSubtitle: "Để đặt bàn hoặc ghé thăm, vui lòng xem trang chi nhánh gần bạn nhất. Với báo chí, hợp tác, đặt tiệc hoặc các yêu cầu khác, vui lòng dùng biểu mẫu bên dưới.",
  contactSubjectCatering: "Đặt tiệc & sự kiện",
  reserveCta: "Đặt bàn",
  reservationPageKicker: "Đặt chỗ",
  reservationRequestButton: "Gửi yêu cầu đặt bàn",
  reservationWord: "đặt bàn",
  reservationExploreLabel: "Xem thực đơn",
  reservationExploreRoute: "/menu",
  experiencesPageTitle: "Trải nghiệm",
  staysPageTitle: "Chỗ nghỉ",
  locationGroupLine: (_count: number) => `${_count} chi nhánh, cùng một tâm huyết với ẩm thực.`,
  otherLocationsHeading: "Các chi nhánh khác",
  seoReservationDescription: (_name: string) => `Đặt bàn tại ${_name}.`,
  viewMenuCta: "Xem thực đơn",
  viewMenuRoute: "/menu",
  findUsKicker: "Tìm chúng tôi",
  visitLocationCta: "Xem chi nhánh này →",
  guestReviewsLabel: "Đánh giá và xếp hạng của khách.",
  whatGuestsSayLabel: "Khách hàng nói gì.",
  openNowLabel: "Đang mở cửa",
  closedLabel: "Đã đóng cửa",
  connectGoogleLocationsCta: "Thêm chi nhánh từ Google Maps",
  temporarilyUnavailableLabel: "Tạm thời không khả dụng",
  viewExperienceCta: "Xem trải nghiệm",
  guestsMaxLabel: "khách tối đa",
  nameLabel: "Họ và tên",
  dateLabel: "Ngày",
  timeLabel: "Giờ",
  selectTimeLabel: "Chọn giờ",
  guestsLabel: "Số khách",
  specialRequestsLabel: "Yêu cầu đặc biệt",
  guestLabel: "khách",
  guestsLabelPlural: "khách",
  goodToKnowKicker: "Thông tin hữu ích",
  locationLabel: "Chi nhánh",
  thankYouLabel: (_name: string) => `Cảm ơn bạn, ${_name}.`,
  callUsLabel: (_phone: string) => `Gọi: ${_phone}`,
  cancelLabel: (_word: string) => `Hủy ${_word}`,
}

registry.vi.experience = {
  ...registry.vi.restaurant,
  ctaRoute: "/experiences",
  contactSubtitle: "Để đặt lớp hoặc xem lịch trống, vui lòng xem trang studio gần bạn nhất. Với báo chí, hợp tác, workshop hoặc các yêu cầu khác, vui lòng dùng biểu mẫu bên dưới.",
  contactSubjectCatering: "Workshop & sự kiện",
  reserveCta: "Đặt lớp học",
  reservationRequestButton: "Gửi yêu cầu đặt chỗ",
  reservationWord: "đặt chỗ",
  reservationExploreLabel: "Xem trải nghiệm",
  reservationExploreRoute: "/experiences",
  locationGroupLine: (_count: number) => `${_count} địa điểm, cùng một trải nghiệm.`,
  otherLocationsHeading: "Các studio khác",
  seoReservationDescription: (_name: string) => `Đặt lớp học tại ${_name}.`,
  viewMenuCta: "Xem trải nghiệm",
  viewMenuRoute: "/experiences",
  visitLocationCta: "Xem studio này →",
  locationLabel: "Studio",
}

registry.vi.service = {
  ...registry.vi.experience,
  assigneeLabel: "Luật sư hoặc nhóm pháp lý",
  assigneeNoun: "luật sư",
  ctaRoute: "",
  contactSubtitle: "Để được tư vấn hoặc hỏi về dịch vụ, vui lòng dùng biểu mẫu bên dưới hoặc liên hệ trực tiếp.",
  contactSubjectCatering: "Dịch vụ",
  reserveCta: "",
  reservationPageKicker: "Tư vấn",
  reservationRequestButton: "Gửi yêu cầu tư vấn",
  reservationWord: "buổi tư vấn",
  reservationExploreLabel: "Xem dịch vụ",
  reservationExploreRoute: "/services",
  experiencesPageTitle: "Dịch vụ",
  staysPageTitle: "Chỗ nghỉ",
  locationGroupLine: (_count: number) => `${_count} địa điểm, một đội ngũ hỗ trợ.`,
  otherLocationsHeading: "Các khu vực phục vụ khác",
  seoReservationDescription: (_name: string) => `Đăng ký tư vấn với ${_name}.`,
  viewMenuCta: "Xem dịch vụ",
  viewMenuRoute: "/services",
  findUsKicker: "Liên hệ",
  visitLocationCta: "Xem thông tin liên hệ",
  connectGoogleLocationsCta: "Thêm thông tin văn phòng từ Google Maps",
  viewExperienceCta: "Xem dịch vụ",
  guestsMaxLabel: "người tối đa",
  specialRequestsLabel: "Chúng tôi có thể giúp gì?",
  guestLabel: "người",
  guestsLabelPlural: "người",
  guestsLabel: "Khách hàng",
  goodToKnowKicker: "Thông tin hữu ích",
  locationLabel: "Văn phòng",
}

// Lodging lists homes at /stays; business address records are not properties.
registry.en.lodging = {
  ...registry.en.experience!,
  ctaRoute: "",
  contactSubtitle: "For availability, bookings, long stays, groups, partnerships or anything else, use the form below.",
  contactSubjectCatering: "Long stays & groups",
  reserveCta: "Check availability",
  reservationPageKicker: "Stays",
  reservationRequestButton: "Request Stay",
  reservationWord: "stay",
  reservationExploreLabel: "View Properties",
  reservationExploreRoute: "",
  seoReservationDescription: (_name: string) => `Request a stay at ${_name}.`,
  viewMenuCta: "View Properties",
  viewMenuRoute: "",
}

registry.th.lodging = {
  ...registry.th.experience!,
  ctaRoute: "",
  contactSubtitle: "หากต้องการสอบถามห้องว่าง การจอง การเข้าพักระยะยาว กลุ่ม พาร์ตเนอร์ หรือเรื่องอื่น ๆ ใช้แบบฟอร์มด้านล่างได้เลย",
  contactSubjectCatering: "เข้าพักระยะยาวและกลุ่ม",
  reserveCta: "ตรวจสอบห้องว่าง",
  reservationPageKicker: "การเข้าพัก",
  reservationRequestButton: "ส่งคำขอจองที่พัก",
  reservationWord: "การเข้าพัก",
  reservationExploreLabel: "ดูที่พัก",
  reservationExploreRoute: "",
  seoReservationDescription: (_name: string) => `ขอจองที่พักที่ ${_name}`,
  viewMenuCta: "ดูที่พัก",
  viewMenuRoute: "",
}

registry.ja.lodging = {
  ...registry.ja.experience!,
  ctaRoute: "",
  contactSubtitle: "空室状況、ご予約、長期滞在、団体、提携、その他のお問い合わせは下記フォームをご利用ください。",
  contactSubjectCatering: "長期滞在・団体",
  reserveCta: "空室を確認する",
  reservationPageKicker: "ご宿泊",
  reservationRequestButton: "宿泊をリクエスト",
  reservationWord: "宿泊",
  reservationExploreLabel: "施設を見る",
  reservationExploreRoute: "",
  seoReservationDescription: (_name: string) => `${_name}のご宿泊をリクエストいただけます。`,
  viewMenuCta: "施設を見る",
  viewMenuRoute: "",
}

registry.vi.lodging = {
  ...registry.vi.experience!,
  ctaRoute: "",
  contactSubtitle: "Để hỏi về phòng trống, đặt chỗ, lưu trú dài ngày, đoàn khách, hợp tác hoặc việc khác, hãy dùng biểu mẫu bên dưới.",
  contactSubjectCatering: "Lưu trú dài ngày & đoàn khách",
  reserveCta: "Xem phòng trống",
  reservationPageKicker: "Lưu trú",
  reservationRequestButton: "Gửi yêu cầu đặt chỗ",
  reservationWord: "kỳ lưu trú",
  reservationExploreLabel: "Xem chỗ nghỉ",
  reservationExploreRoute: "",
  seoReservationDescription: (_name: string) => `Gửi yêu cầu lưu trú tại ${_name}.`,
  viewMenuCta: "Xem chỗ nghỉ",
  viewMenuRoute: "",
}

export function normalizeVertical(vertical: string | null | undefined): string {
  // `organizations.vertical` is NOT NULL (organizations_vertical_check in server/db/schema.ts).
  // Every caller already gates on the site being loaded before calling this,
  // or uses its own local ref for a genuine pre-creation onboarding default —
  // so a missing vertical here means the caller's data source failed to load,
  // not a state to paper over with a default vertical's copy.
  if (vertical == null || vertical === "") {
    throw new Error("normalizeVertical() received a missing vertical — the site data has not loaded correctly.")
  }
  return vertical
}

export function getVerticalLabel(vertical: string | null | undefined): string {
  const v = normalizeVertical(vertical)
  if (v === "service") return "Legal Services"
  if (v === "experience") return "Experience"
  if (v === "restaurant") return "Restaurant"
  if (v === "lodging") return "Vacation rental"
  return "Business"
}

export function getVerticalCopy(vertical: string | null | undefined, locale: string | null | undefined = "en"): VerticalCopy {
  const v = normalizeVertical(vertical)
  const l = String(locale ?? "en") as LocaleCode
  // Vertical copy is written in en, th, ja and vi; a site in another published
  // language reads the English copy.
  const byLocale = Object.prototype.hasOwnProperty.call(registry, l) ? registry[l]! : registry.en
  const copy = byLocale[v as OrganizationVertical]
  if (!copy) throw new Error(`getVerticalCopy() has no registry entry for vertical "${v}".`)
  return copy
}

// Restaurants, professional services and lodging get their schema.org subtype plus
// LocalBusiness; other verticals fall back to the generic LocalBusiness type.
export function getBusinessSchemaTypes(vertical: string | null | undefined): string[] {
  const v = normalizeVertical(vertical)
  if (v === "restaurant") return ["Restaurant", "LocalBusiness"]
  if (v === "service") return ["ProfessionalService", "LocalBusiness"]
  if (v === "lodging") return ["LodgingBusiness", "LocalBusiness"]
  return ["LocalBusiness"]
}
