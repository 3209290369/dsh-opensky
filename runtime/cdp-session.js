// Facade combining BrowserCDP session attachment, RPC and observation-cache method groups.
import { cdpSessionAttachMethods } from './cdp-session-attach.js'
import { cdpSessionRpcMethods } from './cdp-session-rpc.js'
import { cdpSessionObserveMethods } from './cdp-session-observe.js'

export const cdpSessionMethods = { ...cdpSessionAttachMethods, ...cdpSessionRpcMethods, ...cdpSessionObserveMethods }
