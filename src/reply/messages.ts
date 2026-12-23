/** 봇이 보내는 문구. 기획서 8장의 문구를 글자 그대로 옮긴 것이다 */
export const MSG = {
  help: '안녕하세요! 인스타에서 본 옷을 찾아 드리는 봇이에요 👗 마음에 드는 릴스나 게시물을 저한테 공유해 주세요. "이 코트 찾아줘"처럼 한마디 붙이면 더 정확해요.',
  ack: "찾는 중이에요 👀",
  same: "찾았어요! 같은 상품이에요 ✨",
  sameOtherColor: "찾았어요! 같은 상품인데 색이 달라요.",
  identifiedUnavailable: (brand: string, name: string) =>
    `이 옷은 ${brand}의 ${name}예요. 지금 살 수 있는 곳은 못 찾아서, 비슷한 상품을 골랐어요.`,
  /** 기획서에 없는 문구: 브랜드와 상품명은 알아냈는데 비슷한 상품도 없을 때 */
  identifiedOnly: (brand: string, name: string) => `이 옷은 ${brand}의 ${name}예요. 지금 살 수 있는 곳은 못 찾았어요.`,
  similarOnly: "똑같은 건 못 찾았지만, 비슷한 상품을 가격대별로 골랐어요.",
  // ---- 상품 찾기 재설계 (2026-12-23): 재설계 문서 4장과 6.5의 문구 ----
  sameButPrice: "같은 상품은 찾았지만, 말씀하신 가격에 맞는 곳은 없었어요.",
  identifiedNoSeller: "어떤 상품인지는 찾았어요.",
  noSellerNow: "지금 살 수 있는 곳은 못 찾았어요.",
  similarCheaper: "비슷한 디자인, 더 저렴하게 👇",
  similarAlso: "비슷한 상품도 골랐어요 👇",
  priceUnknown: "가격은 페이지에서 확인",
  others: "다른 옷도 찾아드릴까요?",
  outOfScope: "이런 물건은 아직 옷만큼 정확하지 않을 수 있어요.",
  noItems: "옷을 못 찾았어요 😢 옷이 잘 보이는 장면을 캡처해서 보내 주세요.",
  unsupported: "이 콘텐츠는 제가 볼 수 없어요. 화면을 캡처해서 사진으로 보내 주세요.",
  noResults: "비슷한 상품을 찾지 못했어요. 다른 장면이나 다른 옷으로 다시 보내 주세요.",
  error: "지금 찾는 데 문제가 생겼어요. 잠시 후 다시 공유해 주세요.",
  dailyLimit: "오늘은 여기까지 찾아드릴 수 있어요. 내일 다시 만나요!",
  disclosureGeneral: "이 메시지에는 제휴 링크가 포함되어 있으며, 구매 시 일정 수수료를 받을 수 있어요.",
  disclosureCoupang: "이 메시지는 쿠팡 파트너스 활동의 일환으로, 이에 따른 일정액의 수수료를 제공받습니다.",
} as const;
