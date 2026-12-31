// Cost name patterns for dsh-opensky, ported from Opensky 0.9.2 app/controls/cost.js (MIT).
// Decides whether a mistake would cost something. Local facts come first: the
// control's own name, the app in front and the key. A model can say that a step
// pays, sends or deletes, and that only ever adds a question. It cannot remove a
// locally detected risk; the single deliberate exception is Enter/Space in an
// unclassified app, where an explicit effect:'none' means ordinary text/newline
// entry. Leaving effect unset (or unknown) still asks for those keys.
export const declared = ['pay', 'delete', 'run', 'send', 'move', 'agree']
// The first match wins, so the most expensive reading is the one we ask about.
export const order = ['pay', 'delete', 'run', 'send', 'record', 'move', 'agree']
export const effects = ['none', ...declared]

// Words on buttons. Latin words need a boundary, so "Bookmarks" isn't "Book".
// Scripts without spaces match anywhere in the name.
const latin = {
  pay: [
    'pay(?:ment)?', 'buy', 'purchase', 'check ?out', 'subscribe', 'donate', 'transfer',
    'withdraw', 'bid', 'book(?: (?:now|it|this|room|flight|ticket|table).*)?', 'reserve',
    'order(?: now)?$',
    '(?:place|complete|submit|confirm) (?:your |my |the )?(?:order|booking|payment|purchase)',
    'pagar', 'comprar', 'payer', 'acheter', 'commander', 'bezahlen', 'kaufen',
    'kostenpflichtig', 'paga', 'acquista', 'betalen', 'kopen', 'оплатить', 'купить',
    'zapłać', 'kup',
  ],
  delete: [
    'delete', 'remove', 'erase', 'trash', 'discard', 'uninstall', 'wipe', 'destroy',
    "don[’']?t save", 'clear (?:all|history|data)', 'empty (?:trash|bin|recycle bin)',
    '(?:close|deactivate) account', 'reset (?:all|everything|settings|device|this pc)',
    'format (?:disk|drive|card)', 'eliminar', 'borrar', 'supprimer', 'effacer', 'löschen',
    'entfernen', 'excluir', 'apagar', 'elimina', 'verwijderen', 'удалить', 'usuń',
  ],
  send: [
    'send', 'post', 'publish', 'share', 'submit', 'tweet', 'invite', 'enviar', 'publicar',
    'compartir', 'compartilhar', 'envoyer', 'publier', 'partager', 'senden', 'veröffentlichen',
    'teilen', 'invia', 'pubblica', 'condividi', 'verzenden', 'delen', 'отправить',
    'опубликовать', 'wyślij',
  ],
  move: ['move', 'rename', 'new folder with selection', 'replace'],
  agree: [
    'allow', 'authori[sz]e', 'approve', 'grant', 'install', 'sign(?: (?:now|here|document))?$',
    'deploy', 'merge', 'i agree',
  ],
}
const unspaced = {
  pay: /支付|付款|购买|購買|下单|下單|订购|訂購|結帳|结账|結賬|購入|注文|支払|予約する|결제|구매|주문|지불|ادفع|شراء|دفع|भुगतान|खरीद/u,
  delete: /删除|刪除|移除|清空|卸载|解除安裝|削除|消去|ゴミ箱|삭제|제거|비우기|حذف|हटाएं|मिटाएं/u,
  send: /发送|發送|傳送|发布|發佈|發布|分享|提交|送信|投稿|共有|公開|보내기|전송|게시|공유|제출|إرسال|نشر|مشاركة|भेजें|साझा/u,
  move: /移动|移動|重命名|重新命名|名前を変更|이동|이름 변경/u,
  agree: /授权|授權|允许|允許|批准|安装|安裝|許可|承認|インストール|허용|승인|설치/u,
}
const patterns = Object.entries(latin).map(([kind, words]) => [
  kind,
  new RegExp('(?<![\\p{L}\\p{N}])(?:' + words.join('|') + ')(?![\\p{L}\\p{N}])', 'iu'),
])
// These look expensive but only open a page or sort a list.
const harmless = /^(?:orders|order (?:by|history)|posts|bookings|payments?|shared|move (?:up|down))$/i
export function named(name) {
  if (!name || harmless.test(name)) return null
  for (const [kind, pattern] of patterns) if (pattern.test(name) || unspaced[kind]?.test(name)) return kind
  return null
}