// 角色卡类型与空卡：独立小模块，主包逻辑可用，编辑面板本体走 lazy 分包。
export type CharacterCard = {
 name:string; avatar:string; description:string; definition:string; greeting:string;
 language:string; tags:string[]; notes:string; temperature:string;
}
export const blankCard = (name:string):CharacterCard => ({
 name,avatar:'',description:'',definition:'',greeting:'',language:'',tags:[],notes:'',temperature:''
})
