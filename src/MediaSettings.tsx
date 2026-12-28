import type {SubscriptionAccount} from './subscriptionChannels.mjs'
import type {Vendor} from './vendors.mjs'
import type {RouteAggregate} from './routeState.mjs'
import {ImageSettingsForm} from './ImageSettings'
import {SpeechSettingsForm} from './SpeechSettings'
import './MediaSpeechSettings.css'

export function MediaSettings({vendors,fixedMode,subscriptions=[],aggregates=[],voiceAssistantId,imageAssistantId}:{vendors:Vendor[];voiceAssistantId?:string;imageAssistantId?:string;fixedMode:'image'|'audio';subscriptions?:SubscriptionAccount[];aggregates?:RouteAggregate[]}) {
  const compatible=vendors.filter(v=>v.enabled!==false&&!v.hidden&&!v.subscription&&!v.subscriptionAccountId&&!v.subscriptionChannel)
  return fixedMode==='audio'
    ?<SpeechSettingsForm vendors={compatible} voiceAssistantId={voiceAssistantId}/>
    :<ImageSettingsForm key={imageAssistantId} vendors={compatible} allVendors={vendors} subscriptions={subscriptions} aggregates={aggregates} assistantId={imageAssistantId}/>
}
