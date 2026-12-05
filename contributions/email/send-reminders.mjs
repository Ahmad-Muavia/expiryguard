import { dueReminders } from './reminders.mjs';
// Server-only runner. Input is an explicitly opted-in single recipient's product list.
// A scheduler and authenticated database adapter must supply products and durable deduplication.
export async function sendReminders({recipient,products,today,claim,release,apiKey,from,fetcher=fetch}) {
  if (!apiKey || !from || !recipient || typeof claim!=='function' || typeof release!=='function') throw new Error('Missing server configuration');
  const results=[];
  for(const item of dueReminders(products,today)) {
    const key=JSON.stringify([recipient,item.id,item.expiryDate,item.days]);
    if(!await claim(key)) continue;
    try {const response=await fetcher('https://api.resend.com/emails',{method:'POST',headers:{Authorization:`Bearer ${apiKey}`,'Content-Type':'application/json'},body:JSON.stringify({from,to:[recipient],subject:'ExpiryGuard reminder',text:`${item.name}: expires ${item.expiryDate} (${item.days} days remaining).`})});
      if(!response.ok) throw new Error(`Email provider returned ${response.status}`); results.push({id:item.id,sent:true});
    } catch(error) {await release(key);results.push({id:item.id,sent:false,error:String(error.message??error)});}
  }
  return results;
}
