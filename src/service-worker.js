// Thin coordinator. No state in variables, no model here.
chrome.action.onClicked.addListener(async tab=>{
  await chrome.sidePanel.open({tabId:tab.id});
});
chrome.runtime.onMessage.addListener((msg,_s,send)=>{
  if(msg.type==="ping") send({ok:true});
  return true;
});
