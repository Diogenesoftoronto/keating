/**
 * What the words of a sentence give away: a reason, a trouble, an alternative
 * that was weighed. An issue is written before a change and tells how things
 * are; a commit message is written after it, and the same words can then tell
 * what the change does. So each question is asked in its own way for each of
 * them, and a sentence that could mean either is passed over.
 */

const words = (...parts: string[]) => new RegExp(parts.join("|"), "i");

/** A sentence without its side remarks and its code, whose words are not the writer's: "(its own module to avoid a cycle)", "`failed`". */
export const spoken = (said: string): string => said.replace(/(`+)[^`]*\1/g, "code").replace(/\([^()]*\)/g, " ").replace(/\s+/g, " ").trim();

/** What people do to code, as the titles and notes of changes begin. "support" and "pass" are left out where they as often go on with a sentence. */
export const DOING = "add|adjust|allow|apply|avoid|bump|call|catch|change|check|clean|clear|convert|correct|create|delete|disable|document|drop|enable|ensure|expose|extract|factor|fix|fold|force|format|handle|hide|ignore|implement|improve|increase|inline|introduce|keep|let|limit|lint|load|log|make|mark|merge|migrate|move|mute|normali[sz]e|parse|pin|port|prefer|prevent|print|raise|reduce|refactor|regenerate|reject|relax|remove|rename|reorder|reorgani[sz]e|replace|report|require|reset|restore|return|revert|rewrite|run|send|set|show|silence|simplify|skip|sort|split|start|stop|store|switch|sync|test|throw|tidy|treat|trim|turn|tweak|unify|update|upgrade|use|validate|wrap|wire|write";

/* ── A reason ────────────────────────────────────────────────────────────── */

/** An aim: "to avoid a race". After "an option" or "we want", the same words say what a thing does. */
const AIM = String.raw`(?<!\b(?:options?|flags?|methods?|functions?|helpers?|ways?|settings?|parameters?|arguments?|ability|need(?:s|ed)?|want(?:s|ed)?|able|used|ha(?:ve|s|d)|due|tr(?:y|ies|ied|ying)|attempts?|fail(?:s|ed)?|order|likely|going|easy|easier|hard|harder|possible|starts?|seems?|how|where|what) )to (?:avoid|prevent|ensure|make sure|stop|allow|let|help|enable|support|improve|simplify|keep|save|speed up|better|be able|match|protect|reduce)\b`;
/** "so that", and "so it can", but not "So we set it to 1", which goes on with what was done. */
const SO = String.raw`(?<=\S )so (?:we|you|it|they|users?|people|an?|the|that|no|every|any|one|all|our|your|its|their)\b|\bso that\b`;
const SINCE = String.raw`\bsince (?:the|it|we|this|that|there|they|you|not|most|many|some|only|all|both|otherwise)\b|\bsince (?:(?!the\b)\S+ ){1,5}(?:is|are|was|were|does|do|did|has|have|had|can|cannot|could|will|would)\b(?! (?:released|published|added|introduced))`;
/** Words that only ever lead to a reason, even in a title. */
export const BECAUSE = words(SO, SINCE, AIM, String.raw`\b(?:because|in order to|turns? out|turned out|due to|caused by|motivated by|therefore|given that|(?:reasons?|motivation|rationale) (?:for|to|why|behind|is|was|here)|the (?:whole |main |primary )?(?:point|goal|idea|aim|purpose) (?:is|was|of|here|behind))\b`, String.raw`(?:^|[,;.] )otherwise\b`);
/** Words that lead to a reason. */
export const CAUSE = words(SO, SINCE, AIM, String.raw`(?:^|[,;.] )otherwise\b`, String.raw`\b(?:because|in order to|to (?:make it|fix)|instead of|rather than|the (?:\w+ )?(?:reason|motivation|problem|issue|trouble|idea|goal|aim|point|rationale|purpose) (?:is|was|here|being|behind|for|with)|turns? out|turned out|which (?:means?|meant|causes?|caused|leads?|led|makes?|made|breaks?|broke|results?|resulted|lets?|allows?|can|could|is why|was)|this (?:way|means|lets|allows|makes|fixes(?! (?:#|gh-|issue)?\d)|avoids|prevents|ensures|helps|breaks|caused|causes|leads|led|results)|(?:this|that|it) (?:will|would|should|can|could) (?:also )?(?:allow|let|make|mean|help|ensure|prevent|avoid|fix|solve|cause|lead|enable|give|save)|(?:can|could|will|would|may|might) (?:cause|lead to|result in|break)|means? (?:that|you|we|a|an|the|no|every)|meant|mak(?:es?|ing) \S+(?: \S+){0,6} (?:faster|easier|simpler|possible|clearer|smaller|safer?|cheaper|quicker)|due to|caused by|(?:this|that|it|which|and|also|can|could|would|will|may|might) leads? to|result(?:s|ed)? in|for (?:this|that) reason|motivated by|hence|therefore|given that|as (?:it|we|this|that|there|the \S+) (?:is|was|are|were|would|can|could|does|did|do|has|had)|whenever|no longer (?:needed|used|necessary|required|maintained|supported|relevant|true|works?|worked|exists?|makes? sense)|was asked for|asked for this)\b`, String.raw`\bas (?:it|we|this|that|there|they) (?:is|was|are|were|does|did|do|has|had|wo|ca|could|would)n['’]t\b`);
/** Words for something people want. */
export const WISH = /\b(?:allow(?:s|ed|ing)?|lets?|mak(?:es?|ing) it (?:possible|easy|easier|simpler|clear)|(?:users?|people|you|we|one|callers|developers|they|everyone|anyone|others) can\b|useful|helpful|handy|want(?:s|ed)? to|wants?|need(?:s|ed)?|would like|would be (?:nice|great|useful|good|better|helpful)|asked for|requested|easier|convenien\w+|helps?|handle|enables?|possible to|able to|support for|simpler|cleaner|nicer|better|clearer|safer|(?:more|less) (?:robust|consistent|reliable|accurate|readable|flexible|efficient|precise|predictable|intuitive|explicit|obvious|correct|useful|general|maintainable|error-prone|confusing))\b/i;
/** Only a change that says so was made for speed. */
export const SPEED = /\b(?:faster|slow(?:er|ly|ness)?|speed(?:s|up)?|performance|perf|latency|throughput|memory (?:use|usage)|allocations?|\d+(?:\.\d+)?x (?:faster|slower|quicker)|quicker|overhead)\b/i;
/** What is said to be faster or to have been slow, and not merely about performance. */
export const FASTER = /\b(?:faster|quicker|slow(?:er|ly|ness|ed)?|speed(?:s|ed)? (?:it |this |things )?up|\d+(?:\.\d+)?x|(?:from|took|takes|in) (?:about |over |almost )?\d+(?:\.\d+)? ?(?:ms|milliseconds?|s|sec(?:ond)?s?|min(?:ute)?s?))\b/i;
export const HARM = /\b(?:vulnerab(?:le|ilit(?:y|ies))|cve-\d+|security (?:holes?|issues?|bugs?|problems?|fix(?:es)?|advisor(?:y|ies)|reports?)|denial of service)\b/i;

/* ── A trouble ───────────────────────────────────────────────────────────── */

/** Words for something that goes wrong. */
export const TROUBLE = /\b(?:fail(?:s|ed|ing|ures?)?|crash\w*|wrong(?:ly)?|incorrect(?:ly)?|broken|breaks?|broke|bugs?|buggy|regress\w+|leak(?:s|ed|ing|age)?|hangs?|hung|los(?:t|es|ing)|misses|unable|(?:unhandled|uncaught) \w*(?:exceptions?|errors?)|panic(?:s|ked|king)?|surpris\w+|unexpected(?:ly)?|impossible|painful|vulnerab\w+|corrupt\w*|silently|deadlock\w*|race condition|flaky|spurious|bogus|(?:did|do|does)(?: not|n['’]?t) (?:work|run|build|compile|match|handle|support|respect|get|show|load|start|find|update|close)|infinite(?:ly)?|cve-\d+|errors? (?:out|when|if|on|in|was|were|about)|(?:an?|this|these|such|type|import|syntax) errors?)\b/i;
/** Trouble that was looked for and not found, or is kept away. */
export const NO_TROUBLE = /\b(?:no|any|without|not an?|zero|avoids?|avoiding|prevents?|preventing|neither|never) (?:\w+ ){0,2}(?:errors?|bugs?|problems?|issues?|failures?|warnings?|regressions?|crash(?:es)?|exceptions?|fails?|breaks?|hangs?|throw|los(?:e|es|ing))\b/i;
/** Words that may tell of something missing or hard, and may as well describe how a thing works. */
export const LACK = /\b(?:slow(?:er|ly|ness)?|missing|doesn['’]?t|does not|didn['’]?t|did not|isn['’]?t|is not|aren['’]?t|are not|wasn['’]?t|cannot|can['’]?t|couldn['’]?t|could not|won['’]?t|never|errors?|confus\w+|annoy\w*|unfortunately|hard(?:er)? to|difficult|tedious|pain|too (?:slow|many|much|big|large|long|easy|late|early)|only (?:works?|worked|handles?|handled|supports?|supported|looks?|checks?)|not (?:possible|supported|clear|obvious|enough|safe)|no way to|unsafe|twice|ignored|race|stale|problem|trouble|limit(?:ed|ation)s?|lack(?:s|ed|ing)?|frowned|useless|redundant|duplicate[sd]?|deprecated|end of life|unmaintained|abandoned)\b/i;

/** Someone names the trouble: "a bug where …", "the problem was that …". */
const NAMED = words(
  String.raw`\b(?:bugs?|issues?|problems?|errors?|crash(?:es)?|regressions?|race conditions?|deadlocks?|leaks?|edge cases?) (?:(?:in|with|on|for) (?:\S+ ){1,5}?)?(?:where|in which|that (?:caused?|made|led|meant|happened|occurred|prevented|broke|resulted)|(?:was|were) that|when\b)`,
  String.raw`\bregress(?:ed|ions?) (?:from|since|in|introduced|caused)\b`,
  String.raw`\bthe (?:\w+ )?(?:problem|trouble|issue|bug|root cause|culprit|cause) (?:here |there )?(?:was|is|being)\b`,
);
/** How things were until this change. */
const UNTIL = words(
  String.raw`\b(?:previously|until now|up to now|up until (?:now|this)|formerly|before (?:this|that|now)\b|in the past)\b`,
  String.raw`(?:^|[.;:]\s+)before,`,
  String.raw`(?:^|[^\w'’-])(?:it|this|that|they|there|we|you|which|who|what|users|people|everything|nothing|things|[\w-]+s) used to (?!(?:be used|describe|define|store|hold|hel(?:p|ps)|determine|generate|compute|create|build|parse|represent|identify|indicate|control|configure|specify)\b)`,
);
/** How things are, said in a message that is about to change them. */
const AT_PRESENT = /(?:^|[.;:]\s+|\b(?:but|and|that|because|since|as)\s+)(?:currently|at the moment|right now|at present|today|as it stands|as things stand)\b|\b(?:is|are|do|does) currently (?:not|broken|only|always|un\w+|im\w+)\b/i;
/** The old way of doing something, told in the past. */
const OLD_WAY = /\b(?:the|our|its|their|this) (?:old|previous|original|former|earlier|naive|initial|hand-written|hand-rolled) (?:(?!is\b|are\b|be\b|will\b|can\b|should\b|may\b)[\w`'-]+ ){1,4}(?:was|were|had|did|could|would|\w{2,}ed|took|made|kept|left|let|put|ran|got|went|broke|lost|sent|gave|held|threw|read|wrote|built|came|hid|meant)\b/i;
/** What a program was doing until now: "the encoder was passing a local time instead". */
const WAS_DOING = /\b(?:was|were) (?:\w+ly |still |also |always |only |just |not |being )*(?!going\b|trying\b|hoping\b|thinking\b|wondering\b|working on\b|looking\b)\w{2,}ing\b/i;
/** Something went wrong, told in the past. "A failed job" and "the last crash" name a thing and tell nothing. */
const WENT_WRONG = words(
  String.raw`(?<!\b(?:an?|the|any|each|every|all|of|for|on|with|no|previous|last|first|and|or|partial|into|as|by|from|these|those|some|its|their|already|newly|recently|if|that last|that|to|not|never|one|two|three|be|been|being|get|gets) )\b(?:failed|crashed|leaked|misbehaved|panicked|froze|stalled|deadlocked|timed out|blew up|fell over|choked|complained|broke|hung|lost|went (?:missing|wrong|unnoticed|stale|blank|dead)|got (?:lost|stuck|cut|ignored|confused|out of sync|in the way)|ran out of|ended up|stopped working|disappeared|vanished|misread|overwrote|clobbered|swallowed)\b`,
  String.raw`\b(?:was|were|had been|got) (?:\w+ly |all |never |often |sometimes |always |still |also |too |so |just |not )*(?:broken|wrong|missing|incorrect|lost|slow|slower|hard|harder|confus(?:ing|ed)|bunk|bogus|nonsense|impossible|unclear|unused|buggy|flaky|unstable|unreadable|stuck|hidden|clipped|truncated|dead|painful|annoying|error-prone|ignored|overwritten|swallowed|surpris(?:ing|ed)|misleading|useless|redundant|inconsistent|out of date|outdated|stale|unsafe|insecure|vulnerable|undocumented|untested|leaking|failing|crashing|hanging|too \w+|bad|ugly|awkward|difficult|tedious|limited|cut off|left (?:out|behind|open|over)|mishandled|misplaced|duplicated|corrupted|forgotten|asked (?:twice|again))\b`,
  String.raw`\b(?:was|were) (?:never|not) (?:\w+ed|\w+en|set|run|read|sent|shown|kept|put|there|possible|enough|clear|able|obvious|safe|visible|\w+ing)\b`,
  String.raw`(?<!\b(?:i|we) )\b(?:could|did) ?(?:not|n['’]t|never)\b`,
  String.raw`\b(?:we|i) (?:could|did) ?(?:not|n['’]t|never) (?:see|tell|know|have|notice|use|rely|trust|support|handle)\b`,
  String.raw`\b(?:nobody|no one|nothing|none of (?:them|these|it)|neither) (?:\w+ )?(?:could|was|were|did|had|said|told|checked|stopped|prevented|noticed|knew|showed|kept|happened|worked)\b`,
  String.raw`\bthere (?:was|were) (?:no|nothing|only|too|a (?:bug|problem|race|leak|regression))\b`,
  String.raw`\bhad (?:no|to (?:be|do|wait|restart|guess|know|remember|write|use|start|install|pass|call|run|go|type|find|look|open|scroll|re\w+))\b`,
  String.raw`\bwould (?:\w+ly |often |sometimes |always |still |then |just )*(?:crash|fail|hang|panic|lose|break|leak|loop|freeze|time out|throw|error|raise an?|ignore|overwrite|drop|return the wrong|give the wrong|show the wrong|get (?:lost|stuck)|not|never|silently)\b`,
  String.raw`\bkept (?:every|all|\w+ing)\b|\bstayed (?:[\w-]+ ){0,6}(?:after|across|forever|until|even|behind)\b`,
  String.raw`\bno (?:[\w-]+ ){1,3}(?:was|were) (?:\w+ )?(?:possible|\w+ed|shown|sent|kept|given|made)\b`,
  String.raw`(?<!\b(?:is|are|be|been|being|was|were|and|or) )\bonly (?:worked|caught|covered|handled|checked|looked|knew|saw|ran|kept|showed|supported|applied|matched|tested|accepted)\b`,
  String.raw`\bhad (?:\w+ ){0,2}(?:defects?|bugs?|problems?|flaws?|holes?|mistakes?|drawbacks?)\b`,
  String.raw`\bcaused (?!by)(?:\S+ ){0,6}?(?:errors?|fail\w*|crash\w*|hang\w*|problems?|trouble|confusion|issues?|deadlocks?|leaks?|loops?|regressions?|to (?:fail|crash|hang|break|be))\b`,
  String.raw`\b(?:users?|people|someone|somebody|customers|readers|learners|they) (?:\w+ )?(?:reported|complained|noticed|were (?:confused|surprised|unable|stuck|left)|lost|ran into|hit|kept)\b`,
  String.raw`\b(?:prevented|stopped|blocked|hindered|kept) (?:\S+ ){1,8}from \w+ing\b`,
  String.raw`\bmade it (?:hard|impossible|difficult|easy to (?:miss|forget|break|confuse|get))`,
);
/** What the change does, and not what was wrong before it. */
const RESULT = /(?<!\b(?:until|right|before|up to|as of) )\bnow\b|\bno longer\b|\binstead of\b|\b(?:adds?|added) (?:an? )?(?:tests?|check|warning)\b/i;
/** What there is from this change on. */
export const IS_NEW = /\bnow\b|\bno longer\b|\b(?:is|are) gone\b|\bmoved? to\b/i;
/** What cannot happen any more: "…, so that a reader never sees a page that was not finished". */
const KEPT_AWAY = /\bso (?:that )?(?:[\w'’-]+ ){1,5}?(?:never|cannot|can['’]?t|no longer|doesn['’]?t|don['’]?t|isn['’]?t|aren['’]?t|won['’]?t|always|only)\b[^.]*\.?$/i;
/** Something that might happen, or that must not. */
const SUPPOSED = /\b(?:otherwise|if (?:it|we|you|they|this|that|the|an?|one|something|anything)\b|in case|should|must|might|may|would have|whether|unless|to see|make sure|ensures?|expect(?:s|ed)?)\b/i;

/** Said of how it was, these make it a complaint: "until now it always opened a new connection". */
const BURDEN = /\b(?:only|always|every time|each time|had to|needed to|by hand|manually|invalid|twice|again and again|hard-?coded|whole|entire(?:ly)?|too)\b/i;

/**
 * What a message about a change says of the time before it: that something was
 * wrong, or only how it was done. Null when it speaks of neither. How things
 * are "currently" counts near the beginning, where people still describe what
 * they are about to change, and not further down, where they describe the limits
 * of the new.
 */
export function tellsBefore(sentence: string, isOpening = true): "trouble" | "old way" | null {
  const said = sentence.replace(KEPT_AWAY, "");
  const isBad = (TROUBLE.test(said) && !NO_TROUBLE.test(said)) || LACK.test(said) || WENT_WRONG.test(said) || BURDEN.test(said);
  const isOldWay = OLD_WAY.test(said) || WAS_DOING.test(said);
  // How it was comes first: "Previously X failed; now it says why" tells the trouble, whatever follows.
  if (UNTIL.test(said)) return isBad ? "trouble" : "old way";
  if (RESULT.test(said)) return null;
  if (NAMED.test(said) && !NO_TROUBLE.test(said)) return "trouble";
  if (isOpening && AT_PRESENT.test(said) && isBad) return "trouble";
  if (SUPPOSED.test(said)) return null;
  return WENT_WRONG.test(said) || (isOldWay && (isBad || /\binstead\b/i.test(said))) ? "trouble" : isOldWay ? "old way" : null;
}

/* ── An alternative ──────────────────────────────────────────────────────── */

/** Someone weighed another way and did not take it. A thing that is merely replaced, refused or removed was not weighed. */
const WEIGHED = words(
  String.raw`\b(?:i|we|they|also|had|briefly|first|initially|originally) (?:also |had |briefly )?considered (?!harmful|it (?:a|an) (?:bug|error)|as\b)`,
  String.raw`\b(?:was|were|been) (?:also |briefly )?considered(?:,| but| and (?:rejected|dropped|dismissed|discarded)| as an? (?:alternative|option)|\.|$)`,
  String.raw`\b(?:an?|the|one|another|other|possible|only|obvious|simpler|better|cleaner|two|three) (?:\w+ )?alternatives? (?:here |there |to this |to that |considered |i considered |we considered )?(?:is|was|were|are|would|could|might|considered)\b`,
  String.raw`\balternatives? (?:considered|we considered|i considered|i['’]ve considered|we['’]ve considered)\b`,
  String.raw`\balternatively,? (?:we|i|it|one|this) (?:could|might|would)\b`,
  String.raw`\b(?:we|i|one) (?:could|might) (?:also |instead |just |simply |equally )?have\b`,
  String.raw`\b(?:it|this) could (?:also |instead |just |equally )?have been (?:done|made|written|built|solved|fixed|implemented|handled|a|an)\b`,
  String.raw`\b(?:another|a different|a second|the other|one|a third) (?:possible )?(?:options?|approach|possibility|idea|solution|alternative|route|design) (?:here )?(?:is|was|would|could|might)\b`,
  String.raw`\banother way (?:to \w+ (?:this|it|that) )?(?:is|was|would|could|might)\b`,
  String.raw`\b(?:decided|decision|chose|opted|elected|agreed|preferred) (?:not to|against|to not)\b`,
  String.raw`\bruled (?:it |that |this |them )?out\b`,
  String.raw`\b(?:was|were|been|we|i) (?:\w+ )?(?:rejected|dismissed|discarded|abandoned) (?:it |this |that |them )?(?:because|since|as |in favou?r of)`,
  String.raw`\b(?:rather than|instead of|over) .{1,140}\b(?:because|since (?:it|that|this|the)|as (?:that|it|this) (?:would|is|was)|(?:which|as that|that) would)\b`,
  String.raw`\b(?:chose|picked|prefer(?:red)?|went with|settled on|going with|opted for) .{3,90}\b(?:over|rather than|instead of)\b`,
  String.raw`\b(?:that|this|it|which|doing so) would have (?:\w+ly )?(?:required|meant|needed|forced|made (?:it|the)|added|doubled|cost|broken|been (?:too|much|more|a lot))\b`,
  String.raw`\b(?:is|was|were|not|['’]t) (?:not |really )*worth (?:it|the|doing|adding|having|keeping)\b`,
);
/** An attempt that came to nothing. Only of whoever made the change does it say what they turned down, and not of what they could not test or write down. */
const TRIED = /\b(?:we|i) (?:first |initially |originally |also |briefly |had )*(?:tried|thought about|thought of|toyed with|experimented with|looked (?:at|into)|played with|attempted|wanted to|started (?:with|out))\b(?!.{0,60}\b(?:tests?|specs?|docs|documentation|reproduc\w+)\b).{3,220}\b(?:but|however|unfortunately|didn['’]?t|did not|turned out|proved|which (?:would|made|meant|was|broke))\b/i;
/** "Alternatives" and "Considered options" are what forms and records call them. */
export const OPTIONS_SECTION = /\b(?:alternatives?|considered options|options considered|other (?:options|approaches|solutions|ideas)|rejected|what else)\b/i;

/** `byMaker`: written by somebody who had a part in the change. What users tried on their own was never up for decision. */
export const wasWeighed = (said: string, byMaker = true): boolean => WEIGHED.test(said) || (byMaker && TRIED.test(said));
/** Finds the words that tell of an alternative, so that a long sentence is cut around them. */
export const WEIGHED_CUE = words(WEIGHED.source, TRIED.source);

/* ── Neither ─────────────────────────────────────────────────────────────── */

/** Talk about the work rather than about the reason for it. */
export const ASIDE = /\b(?:invasive (?:change|commit|patch|refactor\w*)|(?:big|huge|large|giant) (?:commit|diff|patch|pr)|a bit (?:strange|weird|odd|ugly|hacky|gross)|(?:i|we) (?:never|haven['’]?t|have not|didn['’]?t) (?:investigat|look|test|try|bother)\w*|i (?:have )?no idea|left (?:for|as an)|(?:in|for) (?:a )?(?:follow[- ]?up|subsequent|later|future) (?:commits?|prs?|patch\w*|change|work)|(?:next|previous|last|following) commit|locally|blocked (?:by|on|locally)|let me know|please (?:review|let|merge|see|note|check|feel)|thanks?|thank you|lgtm|my first|first (?:pr|contribution|time)|sorry|feel free|happy to|i(?:'ve| have) (?:read|added|updated|tested|run|also|signed)|tests? (?:pass|passing|added|are included)|todo|wip|screenshots?|steps to reproduce|expected behaviou?r|actual behaviou?r|to reproduce|this pr is|code of conduct|contributing guide|(?:on|in) my (?:machine|system|laptop)|ping|bump(?:ing)?|reviewers?|merge conflicts?|rebased?|not sure|any (?:thoughts|feedback|ideas)|what do you think|hope this|hi all|hello|figure (?:something|it|this|that) out|at (?:the )?very least|suggested by|(?:not|n['’]t) intended to|(?:i['’]m|i am) not (?:too |very |really |so |entirely |completely )*(?:happy|convinced|fond|proud|a fan)|the easiest thing to do|(?:impact|change) (?:analysis|detection)|no (?:functional|behaviou?r(?:al)?|application|source|code|api|user-facing|visible|intended) (?:\w+ )?changes?|no \w+ (?:symbols?|code|files?|behaviou?r) (?:was |were |has |have )?(?:changed|touched)|(?:discuss(?:ion|ions|ed)|details?|context|background) (?:\w+ ){0,5}(?:in|at|on|under|see) (?:#|gh-)\d+)\b|^(?:hi|hey|note|nb|ps|edit|update|disclaimer)\b/i;
/** A remark on something else, or on words that a quote beginning like this leaves out. */
export const BESIDE = /^\W*(?:(?:but|however|also|besides|btw|by the way|in addition|additionally|nb|ps)\b|note(?: that\b|:))/i;
/** The words of a form that nobody filled in. */
export const TEMPLATE = /\b(?:a clear and concise description|add any other context|ex\. i['’]m always frustrated|is your feature request related|(?:please )?(?:describe|explain|include|provide|list|link to|tick|check|delete|replace|fill) (?:the|your|any|all|this|in|here|below|options|a)\b.{0,60}\b(?:here|below|above|applicable|relevant|issue|change|section|template|proposed)|what kind of change does this|before (?:submitting|opening|creating)|if applicable|for example: ?$)/i;
/** What goes along with a change and gives no reason for it: how it was checked, and its documents. */
export const PROOF = /\b(?:tests?|tested|testing|test-only|specs?|fixtures?|verified|checked (?:by|with|on|against|in)|type-?checks?|(?:all|every) checks?|(?:was|were|are|is) (?:not |also )?(?:run|executed)\b|coverage|on the base build|exit (?:code )?\d|benchmarks? (?:show|run|say)|linters?|linting|docs|doc ?strings?|doscstrings?|documentation|readme|changelog|typos?)\b/i;
/** What the change does not do, or not yet. */
export const LIMITS = /\b(?:probably|presumably|(?:un)?likely|still (?:be |is |are |not )?(?:incorrect|wrong|broken|fails?|missing|slow|open|to do)|an example of|known (?:issues?|limitations?)|limitations?|caveats?|out of scope|not (?:yet|covered|handled|supported) (?:here|yet)?|comes? next|for now|so far|in theory|perhaps|maybe|in the (?:near |not too distant )?future|eventually|at some point|some day|later on|(?:sensible|possible|nice|further|future|obvious|good) (?:enhancements?|improvements?|additions?|next steps?)|(?:might|could|may) be (?:nice|worth|good|better|improved|extended))\b/i;
/** One thing more, after the reason has been given. */
export const ALSO = /^(?:also|additionally|furthermore|moreover|besides|finally|lastly|while (?:we['’]re|i['’]m|here|at it)|in addition|note that|(?:we|i|it) also|by the way|btw|(?:un)?like \w+|for example|e\.g\.|see\b)/i;
/** One point of several, or how it was done. */
export const DETAIL = /^(?:(?:first|second|third|fourth|last)(?:ly)?,|\d[.)]|in order to (?:implement|do|achieve|accomplish|get (?:this|it|that|there)|make (?:this|it|that))|so)(?:\s|$)/i;
/** How it was done. */
export const HOW = /^(?:the (?:key|main|actual|only|real|biggest) (?:change|fix|trick|part)|the (?:fix|solution|trick|approach|implementation)|(?:this|it) (?:works|is done|is achieved|does (?:this|that|so))|we (?:do|did|achieve|solve) (?:this|that|so|it)\b|in particular, we (?:now )?(?:need|have|do|use))\b/i;
/** An example follows, and the quote would end without it: "like this:", ", ex:". */
export const LEADS_ON = /(?:\blike (?:this|so|these)|\bas follows|\bthe following|\bfor example|\bsuch as|\be\.?g|\bex)[\s.:,]*$/i;
/** The next sentence takes back what this one grants: "We need something like it. However, …". */
export const TURNS = /^(?:but|however|unfortunately|sadly|alas|that said)\b/i;
/** A condition on something named before: "If it isn't, …". */
export const DANGLING = /^(?:if|when|since|because|although|though|while|whenever|unless|until|once|even if|even though|as)\s+(?:it|this|that|they|these|those|so|not|he|she|both|neither|one)\b/i;
/** A sentence that only says what was done. */
export const RESTATES = new RegExp(`^(?:(?:this|the|my) (?:commit|pr|pull request|patch|change|changeset|mr|diff|branch|series)\\b|(?:also|then|and|we|i|it)?\\s*(?:now\\s+|also\\s+)?(?:${DOING}|(?:${DOING})(?:e?s|e?d)|adding|removing|updating|using|moving|renaming|refactoring|changing|replacing|made|making|did|includes?|brings?)\\b)`, "i");
export const WHY_SECTION = /\b(?:why|motivation|problem|background|context|rationale|reason|purpose|goal|issue|need|what(?:'s| is) wrong|current behaviou?r|pain|use case)\b/i;
export const HOW_SECTION = /\b(?:test\w*|checklist|how|steps?|environment|screenshots?|todo|to do|changes?|files?|usage|examples?|api|version|logs?|reproduc\w*|validation|verification|qa|deploy\w*|type of change|migration|release notes?)\b/i;

/** How much of a sentence is names from the code, from 0 to 1: a newcomer cannot read "questionFeedbackRequest, judgeQuestion and a cached checker". */
export function codeShare(said: string): number {
  const all = said.split(/\s+/).filter((word) => /[\p{L}]{2}/u.test(word));
  return all.length ? all.filter((word) => /[a-z\d][A-Z]|\w_\w|\w\.\w+\(|\w\/\w+\/|\(\)|^[@$-]{1,2}\w|`/.test(word)).length / all.length : 1;
}
