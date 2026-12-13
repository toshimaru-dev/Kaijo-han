/** Original design catalog. Equipment descriptions are proposals, never executable rules. */
export type CharacterId = 'nagi' | 'ito' | 'saku' | 'yura' | 'towa';
export type ItemId = 'echo-fold' | 'trace-slate' | 'pair-bracket' | 'reason-ring' | 'turn-pebble';
export type ThemeColor = `#${string}`;
export interface CharacterDefinition {
  readonly id: CharacterId;
  readonly seat: 1 | 2 | 3 | 4 | 5;
  readonly name: string;
  readonly romanizedName: string;
  readonly role: string;
  readonly personality: string;
  readonly appearance: string;
  readonly color: ThemeColor;
  readonly quote: string;
  readonly symbol: string;
  readonly itemId: ItemId;
  readonly svgPath: `/assets/characters/${CharacterId}.svg`;
}
export interface ItemDefinition {
  readonly id: ItemId;
  readonly name: string;
  readonly ownerId: CharacterId;
  readonly color: ThemeColor;
  readonly appearance: string;
  readonly svgPath: `/assets/items/${ItemId}.svg`;
  readonly effectStatus: 'proposal';
  readonly proposedEffect: string;
  readonly proposedTiming: string;
  readonly proposedUsesPerGame: 1;
}

export const CHARACTERS = [
  {
    "id": "nagi",
    "name": "凪織",
    "romanizedName": "Nagi",
    "role": "照合係",
    "personality": "言葉の食い違いをほどき、全員の認識を揃える。落ち着いているが、曖昧な断言には首をかしげる。",
    "appearance": "左右に広がる短い髪、丸い眼鏡、直線の立ち襟。胸には二本線。",
    "color": "#8874B5",
    "quote": "同じことを見ているか、確かめよう。",
    "itemId": "echo-fold",
    "symbol": "二本線",
    "seat": 1,
    "svgPath": "/assets/characters/nagi.svg"
  },
  {
    "id": "ito",
    "name": "糸歩",
    "romanizedName": "Ito",
    "role": "記録係",
    "personality": "小さな発言を拾い、判断の道筋を残す。几帳面だが結論を急がず、仲間が考える余白を守る。",
    "appearance": "片側だけの大きな丸い結び髪、斜め前髪、重なる襟。胸には四角。",
    "color": "#669C89",
    "quote": "その一言、残しておくね。",
    "itemId": "trace-slate",
    "symbol": "四角",
    "seat": 2,
    "svgPath": "/assets/characters/ito.svg"
  },
  {
    "id": "saku",
    "name": "朔路",
    "romanizedName": "Saku",
    "role": "段取り係",
    "personality": "作業の順番と対象を明確にする。大らかな性格で、焦った仲間にも短く具体的な言葉で寄り添う。",
    "appearance": "背の高い角形の髪、太い眉、幅広い肩、片側に留めた襟。胸には山形。",
    "color": "#9B8572",
    "quote": "まず、どこを指すか決めよう。",
    "itemId": "pair-bracket",
    "symbol": "山形",
    "seat": 3,
    "svgPath": "/assets/characters/saku.svg"
  },
  {
    "id": "yura",
    "name": "揺良",
    "romanizedName": "Yura",
    "role": "観測係",
    "personality": "数字の並びから、見落とした根拠を探す。好奇心が強く、わからないことを素直に口にする。",
    "appearance": "丸い頭頂と左右に張り出すボブ、広い額、丸襟。胸には円。",
    "color": "#8C8298",
    "quote": "わからない所から、見てみよう。",
    "itemId": "reason-ring",
    "symbol": "円",
    "seat": 4,
    "svgPath": "/assets/characters/yura.svg"
  },
  {
    "id": "towa",
    "name": "灯和",
    "romanizedName": "Towa",
    "role": "調整係",
    "personality": "班の会話の速さを整え、一人ずつ声を拾う。柔らかな物腰で、迷っている仲間を置いていかない。",
    "appearance": "短く刈った髪と中央の明るい一房、横長の耳当て、高い開き襟。胸には十字。",
    "color": "#86918D",
    "quote": "全員の声が届いてから。",
    "itemId": "turn-pebble",
    "symbol": "十字",
    "seat": 5,
    "svgPath": "/assets/characters/towa.svg"
  }
] as const satisfies readonly CharacterDefinition[];

export const ITEMS = [
  {
    "id": "echo-fold",
    "name": "復唱ひだ",
    "ownerId": "nagi",
    "color": "#8874B5",
    "appearance": "二枚の板を蛇腹でつないだ、小さな折り畳み式の確認具。二本線が目印。",
    "svgPath": "/assets/items/echo-fold.svg",
    "effectStatus": "proposal",
    "proposedEffect": "現在の手番の仮宣言（行動名・対象位置・その行動が要求する宣言数字のみ）を共有確認欄に一度だけ固定表示する。実行前なら手番者が訂正してよい。隠れた情報の照会や正誤判定は行わない。",
    "proposedTiming": "通常行動を選んだ後、確定して解決する前。",
    "proposedUsesPerGame": 1
  },
  {
    "id": "trace-slate",
    "name": "道筋板",
    "ownerId": "ito",
    "color": "#669C89",
    "appearance": "角が欠けた薄い記録板。大きな四角い枠と三本の記録溝を持つ。",
    "svgPath": "/assets/items/trace-slate.svg",
    "effectStatus": "proposal",
    "proposedEffect": "直前に完了した通常行動の公開結果一件を、共有メモ欄へ一度だけ複写する。公開されなかった数字・色・個人の手元情報は含めない。履歴がない場合は使えない。",
    "proposedTiming": "自分の手番の開始時、通常行動の選択前。",
    "proposedUsesPerGame": 1
  },
  {
    "id": "pair-bracket",
    "name": "ふたつ留め",
    "ownerId": "saku",
    "color": "#9B8572",
    "appearance": "二つの角形クリップを短い帯でつないだ位置合わせ具。山形の刻印。",
    "svgPath": "/assets/items/pair-bracket.svg",
    "effectStatus": "proposal",
    "proposedEffect": "今回のダブル探知で選ぶ合法な対象二か所に、解決まで残る仮の位置マーカーを置く。位置の取り違えを防ぐだけで、数字・色の情報や成功保証は得られない。",
    "proposedTiming": "自分がダブル探知の対象を選ぶ時、確定前。",
    "proposedUsesPerGame": 1
  },
  {
    "id": "reason-ring",
    "name": "根拠環",
    "ownerId": "yura",
    "color": "#8C8298",
    "appearance": "片側に短い持ち手がある、穴の大きな環。小さなレンズや文字は付けない。",
    "svgPath": "/assets/items/reason-ring.svg",
    "effectStatus": "proposal",
    "proposedEffect": "既に全員へ公開されている結果または共有メモ一件を選び、この手番の根拠として囲む。手番終了で囲みは消える。非公開コードを囲んで調べることはできない。",
    "proposedTiming": "自分の手番中、通常行動の確定前。公開情報がない時は使用不可。",
    "proposedUsesPerGame": 1
  },
  {
    "id": "turn-pebble",
    "name": "声待ち石",
    "ownerId": "towa",
    "color": "#86918D",
    "appearance": "十字の溝を持つ丸みのある小石形の卓上具。側面に一つだけ大きな押し面。",
    "svgPath": "/assets/items/turn-pebble.svg",
    "effectStatus": "proposal",
    "proposedEffect": "全員に「相談中」の共通表示を出し、手番者が閉じるまで通常行動の確定を保留する。追加の質問回答や情報公開を強制しない。手番者はいつでも解除でき、追加手番は得られない。",
    "proposedTiming": "自分の手番中、通常行動の確定前。解決開始後は使えない。",
    "proposedUsesPerGame": 1
  }
] as const satisfies readonly ItemDefinition[];
