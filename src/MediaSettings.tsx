import type {SubscriptionAccount} from './subscriptionChannels.mjs'
import type {Vendor} from './vendors.mjs'
import {ImageSettingsForm} from './ImageSettings'
import {SpeechSettingsForm} from './SpeechSettings'
import './MediaSpeechSettings.css'

export function MediaSettings({vendors,fixedMode,subscriptions=[],voiceAssistantId,imageAssistantId}:{vendors:Vendor[];voiceAssistantId?:string;imageAssistantId?:string;fixedMode:'image'|'audio';subscriptions?:SubscriptionAccount[]}) {
  const compatible=vendors.filter(v=>v.enabled!==false&&!v.subscription&&!v.subscriptionAccountId&&!v.subscriptionChannel)
  return fixedMode==='audio'
    ?<SpeechSettingsForm vendors={compatible} voiceAssistantId={voiceAssistantId}/>
    :<ImageSettingsForm key={imageAssistantId} vendors={compatible} allVendors={vendors} subscriptions={subscriptions} assistantId={imageAssistantId}/>
}
