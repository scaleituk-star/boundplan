// Content script: extract descriptors, execute approved steps only.
function descriptors(){
  const els=[...document.querySelectorAll("a,button,input,textarea,select,h1,h2,h3,table,form,[role]")];
  return els.map(el=>({tag:el.tagName, role:el.getAttribute("role")||"", label:(el.getAttribute("type")==="password"?"":el.getAttribute("aria-label")||el.innerText||el.getAttribute("placeholder")||el.getAttribute("name")||""), type:el.getAttribute("type")||"", href:el.href||"", visible:!!(el.offsetWidth||el.offsetHeight)}));
}
chrome.runtime.onMessage.addListener((msg,_s,send)=>{
  if(msg.type==="snapshot") send({url:location.href,title:document.title,elements:descriptors()});
  return true;
});
