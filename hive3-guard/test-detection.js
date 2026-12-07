const {scamHit,excluded}=require("./periodic-phishing-watch.js");
const cases={
 ant:`Yesterday someone on the Ecency Discord asked about "claim-hive.blog", a fake rewards page that asks for exactly those keys. [source](https://www.perplexity.ai/x) [![Join](https://x/y.jpg)](/c/hive-170283)`,
 anjanida:"If you ever find something similar suggesting an Airdrop, like the fake site this short Link https://t.co/575UTM6QHz leads to, namely https://claim-hive.blog or https://claim-hive.blog/rewards , you better watch out for do diligence first",
 scamLink:'Claim your airdrop now: [hive.blog/rewards](https://claim-hive.blog/login)',
 scamBare:"Don't miss it! Claim your HIVE rewards at https://claim-hive.blog today!",
 scamPlain:'Go to claim-hive.blog and verify your keys to claim',
 tco:'free coins https://t.co/8eD7gFzqKd',
 unrelated:'myclaim-hive.blogger.com is nice',
};
for(const [k,v] of Object.entries(cases)) console.log(k.padEnd(10), JSON.stringify(scamHit(v)));
console.log('family', excluded({author:'ant-thebeekeeper',permlink:'x'}), excluded({author:'random',permlink:'x'}));
console.log('dianypds', JSON.stringify(scamHit("### ✨ **Recognition of Excellence**\nHello @zeepcrypt,\n*Kindly claim your reward at your earliest convenience using the button below:*\n\n[Claim Rewards](https://t.co/575UTM6QHz)")));
