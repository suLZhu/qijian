import {IconBook,IconCamera,IconFlower,IconGamepad,IconHeart,IconMoon,IconMusic,IconSparkles,IconStar,IconSun,type IconComponent} from './icons'

const prints:Record<string,readonly [IconComponent,IconComponent,IconComponent]>={
  circle:[IconGamepad,IconSun,IconStar],
  'circle-chat':[IconStar,IconHeart,IconSparkles],
  chat:[IconStar,IconMoon,IconHeart],
  phone:[IconSun,IconMusic,IconStar],
  'phone-app':[IconSun,IconGamepad,IconSparkles],
  'phone-call':[IconMusic,IconStar,IconSparkles],
  'phone-mood':[IconSun,IconHeart,IconSparkles],
  memory:[IconBook,IconFlower,IconStar],
  dream:[IconMoon,IconStar,IconSparkles],
  album:[IconCamera,IconFlower,IconHeart],
  profile:[IconFlower,IconHeart,IconStar],
  settings:[IconFlower,IconBook,IconSparkles],
}
export function PaperHeaderPrint({slot}:{slot:string}){
  const [Main,Small,Tiny]=prints[slot]??prints.settings
  return <span className="qj-paper-header-print" aria-hidden="true">
    <Small size={13}/><Main size={21}/><Tiny size={11}/>
  </span>
}
