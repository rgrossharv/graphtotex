//! Conservative geometry-to-math reconstruction. All TeX is generated here;
//! PDF text can never supply executable TeX commands. Searches have fixed caps
//! so a hostile page with overlapping glyphs does not trigger quadratic work.
use crate::{escape_tex, Rule, Span};
use std::ops::Deref;

#[derive(Clone, Debug)]
pub(crate) struct Fragment {
    pub span: Span,
    math: Option<String>,
}
impl Deref for Fragment {
    type Target = Span;
    fn deref(&self) -> &Span { &self.span }
}
fn math_font(font: &str) -> bool {
    let font = font.to_ascii_lowercase();
    ["cmmi", "cmsy", "cmex", "msam", "msbm", "lmmath", "latinmodernmath", "cambr ia math", "cambriamath", "stix", "mathitalic", "mathsymbol", "mtmi", "mtsy", "txmi", "txsy", "pxmi", "pxsy"].iter().any(|name| font.contains(name))
}
fn command(c: char) -> Option<&'static str> {
    Some(match c {
        'α'=>"\\alpha",'β'=>"\\beta",'γ'=>"\\gamma",'δ'=>"\\delta",'ε'=>"\\varepsilon",'ϵ'=>"\\epsilon",'ζ'=>"\\zeta",'η'=>"\\eta",'θ'=>"\\theta",'ϑ'=>"\\vartheta",'ι'=>"\\iota",'κ'=>"\\kappa",'λ'=>"\\lambda",'μ'=>"\\mu",'ν'=>"\\nu",'ξ'=>"\\xi",'π'=>"\\pi",'ϖ'=>"\\varpi",'ρ'=>"\\rho",'ϱ'=>"\\varrho",'σ'=>"\\sigma",'ς'=>"\\varsigma",'τ'=>"\\tau",'υ'=>"\\upsilon",'φ'=>"\\varphi",'ϕ'=>"\\phi",'χ'=>"\\chi",'ψ'=>"\\psi",'ω'=>"\\omega",
        'Γ'=>"\\Gamma",'Δ'=>"\\Delta",'Θ'=>"\\Theta",'Λ'=>"\\Lambda",'Ξ'=>"\\Xi",'Π'=>"\\Pi",'Σ'=>"\\Sigma",'Υ'=>"\\Upsilon",'Φ'=>"\\Phi",'Ψ'=>"\\Psi",'Ω'=>"\\Omega",
        '−'|'‐'=>"-",'×'=>"\\times",'÷'=>"\\div",'·'|'⋅'=>"\\cdot",'±'=>"\\pm",'∓'=>"\\mp",'∞'=>"\\infty",'∂'=>"\\partial",'∇'=>"\\nabla",'∑'=>"\\sum",'∏'=>"\\prod",'∐'=>"\\coprod",'∫'=>"\\int",'∬'=>"\\iint",'∭'=>"\\iiint",'∮'=>"\\oint",'√'=>"\\surd",'∈'=>"\\in",'∉'=>"\\notin",'∋'=>"\\ni",'∅'=>"\\emptyset",'∀'=>"\\forall",'∃'=>"\\exists",'¬'=>"\\neg",'∧'=>"\\land",'∨'=>"\\lor",'∩'=>"\\cap",'∪'=>"\\cup",'⊂'=>"\\subset",'⊃'=>"\\supset",'⊆'=>"\\subseteq",'⊇'=>"\\supseteq",'⊊'=>"\\subsetneq",'⊈'=>"\\nsubseteq",'≤'=>"\\leq",'≥'=>"\\geq",'≠'=>"\\neq",'≈'=>"\\approx",'≃'=>"\\simeq",'≅'=>"\\cong",'≡'=>"\\equiv",'∼'=>"\\sim",'∝'=>"\\propto",'≪'=>"\\ll",'≫'=>"\\gg",'⊥'=>"\\perp",'∥'=>"\\parallel",'∣'=>"\\mid",'∤'=>"\\nmid",'→'=>"\\to",'←'=>"\\leftarrow",'↔'=>"\\leftrightarrow",'⇒'=>"\\Rightarrow",'⇐'=>"\\Leftarrow",'⇔'=>"\\Leftrightarrow",'↦'=>"\\mapsto",'↗'=>"\\nearrow",'↘'=>"\\searrow",'∘'=>"\\circ",'⊗'=>"\\otimes",'⊕'=>"\\oplus",'⊙'=>"\\odot",'ℝ'=>"\\mathbb{R}",'ℂ'=>"\\mathbb{C}",'ℕ'=>"\\mathbb{N}",'ℤ'=>"\\mathbb{Z}",'ℚ'=>"\\mathbb{Q}",'ℙ'=>"\\mathbb{P}",'ℓ'=>"\\ell",'ℏ'=>"\\hbar",'ℜ'=>"\\Re",'ℑ'=>"\\Im",'ℵ'=>"\\aleph",'∠'=>"\\angle",'△'=>"\\triangle",'⋯'=>"\\cdots",'…'=>"\\ldots",'⋮'=>"\\vdots",'⋱'=>"\\ddots",'⌊'=>"\\lfloor",'⌋'=>"\\rfloor",'⌈'=>"\\lceil",'⌉'=>"\\rceil",'⟨'=>"\\langle",'⟩'=>"\\rangle",'′'=>"'",'″'=>"''",'‴'=>"'''",'°'=>"^{\\circ}",
        _=>return None
    })
}
fn script_char(c: char) -> Option<(char, char)> {
    Some(match c {
        '⁰'=>('^','0'),'¹'=>('^','1'),'²'=>('^','2'),'³'=>('^','3'),'⁴'=>('^','4'),'⁵'=>('^','5'),'⁶'=>('^','6'),'⁷'=>('^','7'),'⁸'=>('^','8'),'⁹'=>('^','9'),'ⁿ'=>('^','n'),'ⁱ'=>('^','i'),'⁺'=>('^','+'),'⁻'=>('^','-'),'₀'=>('_','0'),'₁'=>('_','1'),'₂'=>('_','2'),'₃'=>('_','3'),'₄'=>('_','4'),'₅'=>('_','5'),'₆'=>('_','6'),'₇'=>('_','7'),'₈'=>('_','8'),'₉'=>('_','9'),'ₙ'=>('_','n'),'ᵢ'=>('_','i'),_=>return None
    })
}
fn function(text: &str) -> bool {
    matches!(text,"sin"|"cos"|"tan"|"cot"|"sec"|"csc"|"arcsin"|"arccos"|"arctan"|"sinh"|"cosh"|"tanh"|"log"|"ln"|"exp"|"lim"|"limsup"|"liminf"|"max"|"min"|"sup"|"inf"|"det"|"dim"|"ker"|"gcd"|"hom"|"Pr")
}
fn math_text(text: &str) -> String {
    let text = text.trim();
    if function(text) { return format!("\\{text} "); }
    let mut out = String::new();
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if let Some((kind, value)) = script_char(c) {
            out.push(kind); out.push('{'); out.push(value);
            while let Some((next_kind, next)) = chars.peek().copied().and_then(script_char) {
                if kind != next_kind { break; }
                out.push(next); chars.next();
            }
            out.push('}');
        } else if let Some(cmd) = command(c) {
            out.push_str(cmd);
            if cmd.ends_with(|x: char| x.is_ascii_alphabetic()) { out.push(' '); }
        } else {
            match c {
                '\\'=>out.push_str("\\backslash "),
                '{'=>out.push_str("\\{"),'}'=>out.push_str("\\}"),'$'=>out.push_str("\\$"),'&'=>out.push_str("\\&"),'#'=>out.push_str("\\#"),'%'=>out.push_str("\\%"),'_'=>out.push_str("\\_"),'^'=>out.push_str("\\hat{}"),'~'=>out.push_str("\\sim "),
                _ if c.is_whitespace() || c.is_control()=>{},
                _=>out.push(c)
            }
        }
    }
    out
}
fn eligible(text: &str) -> bool {
    let text = text.trim();
    if text.is_empty() { return false; }
    function(text) || text.chars().all(|c| c.is_numeric() || !c.is_alphabetic() || command(c).is_some()) || text.chars().filter(|c| c.is_alphabetic()).count() <= 2
}
fn seed(span: &Span) -> bool {
    (math_font(&span.font) && eligible(&span.text)) || span.text.chars().any(|c| command(c).is_some() || script_char(c).is_some() || "=<>+".contains(c))
}
fn unit_width(c: char) -> f64 {
    match c { ' '| '\t' => 0.28, 'i'|'l'|'I'|'.'|','|'!'|':'|';' => 0.28, 'm'|'w'|'M'|'W'=>0.82, _=>0.52 }
}
/// Split mixed text runs without inventing exact per-glyph positions. Whitespace
/// and font changes remain boundaries; extraction can provide glyph spans for
/// more precise geometry. Text token contents themselves are unchanged.
fn fragments(spans: Vec<Span>) -> Vec<Fragment> {
    let mut out = Vec::new();
    for span in spans {
        let chars: Vec<char> = span.text.chars().collect();
        let total: f64 = chars.iter().map(|c| unit_width(*c)).sum();
        let mut start=0;
        let mut offset=0.0;
        while start < chars.len() {
            if chars[start].is_whitespace() { offset+=unit_width(chars[start]); start+=1; continue; }
            let mut end=start+1;
            if chars[start].is_alphanumeric() {
                while end<chars.len() && (chars[end].is_alphanumeric() || script_char(chars[end]).is_some()) { end+=1; }
            }
            let weight:f64=chars[start..end].iter().map(|c|unit_width(*c)).sum();
            let mut s=span.clone();
            s.text=chars[start..end].iter().collect();
            s.x=span.x+span.width*offset/total.max(0.001);
            s.width=span.width*weight/total.max(0.001);
            let math=seed(&s).then(||math_text(&s.text));
            out.push(Fragment{span:s,math});
            offset+=weight; start=end;
        }
    }
    out
}
fn source_math(f: &Fragment) -> String { f.math.clone().unwrap_or_else(||math_text(&f.text)) }
fn index_y(items:&[Option<Fragment>])->Vec<(f64,usize)> {
    let mut order:Vec<_>=items.iter().enumerate().filter_map(|(i,a)|a.as_ref().map(|a|(a.y,i))).collect();
    order.sort_unstable_by(|a,b|a.0.total_cmp(&b.0)); order
}
fn nearby_y(order:&[(f64,usize)],y:f64,radius:f64)->impl Iterator<Item=usize>+'_ {
    let lo=order.partition_point(|(v,_)|*v<y-radius);
    order[lo..].iter().take_while(move |(v,_)|*v<=y+radius).take(512).map(|(_,i)|*i)
}
fn merge_group(mut group:Vec<Fragment>)->String {
    attach_scripts(&mut group);
    group.sort_by(|a,b|a.x.total_cmp(&b.x));
    group.iter().map(source_math).collect::<Vec<_>>().join("")
}
fn fractions(items:&mut [Option<Fragment>],rules:&[Rule],body:f64)->usize {
    let order=index_y(items);
    let mut rules:Vec<_>=rules.iter().filter(|r|r.x.is_finite()&&r.y.is_finite()&&r.width.is_finite()&&r.thickness.is_finite()&&r.width>body*0.2&&r.width<body*40.0&&r.thickness>=0.0&&r.thickness<body*0.15).take(4096).collect();
    rules.sort_by(|a,b|a.width.total_cmp(&b.width));
    let mut count=0;
    for rule in rules {
        let mut above=Vec::new(); let mut below=Vec::new();
        for i in nearby_y(&order,rule.y,body*2.7) {
            let Some(a)=&items[i] else {continue};
            if !eligible(&a.text)&&a.math.is_none() {continue;}
            let center=a.x+a.width*0.5;
            if center<rule.x || center>rule.x+rule.width || a.x<rule.x-body*0.15 || a.x+a.width>rule.x+rule.width+body*0.15 {continue;}
            let delta=a.y-rule.y;
            if delta < -body*0.08 && delta > -body*2.2 {above.push(i);}
            if delta > body*0.35 && delta < body*2.5 {below.push(i);}
        }
        if above.is_empty()||below.is_empty()||above.len()+below.len()>64 {continue;}
        let ay=above.iter().filter_map(|i|items[*i].as_ref()).map(|a|a.y).fold(f64::NEG_INFINITY,f64::max);
        let by=below.iter().filter_map(|i|items[*i].as_ref()).map(|a|a.y).fold(f64::INFINITY,f64::min);
        above.retain(|i|items[*i].as_ref().is_some_and(|a|ay-a.y<body*0.85));
        below.retain(|i|items[*i].as_ref().is_some_and(|a|a.y-by<body*0.85));
        // A fraction's denominator has its baseline below the bar; nearby text
        // from an unrelated paragraph must not satisfy the test by itself.
        let size=above.iter().chain(&below).filter_map(|i|items[*i].as_ref()).map(|a|a.size).fold(0.0,f64::max);
        if ay<rule.y-size*1.6 || by>rule.y+size*2.0 {continue;}
        let anchor=above[0];
        let mut fragment=items[anchor].as_ref().unwrap().clone();
        let numerator=above.into_iter().filter_map(|i|items[i].take()).collect();
        let denominator=below.into_iter().filter_map(|i|items[i].take()).collect();
        fragment.math=Some(format!("\\frac{{{}}}{{{}}}",merge_group(numerator),merge_group(denominator)));
        fragment.span.text="fraction".into();
        fragment.span.x=rule.x;fragment.span.width=rule.width;fragment.span.y=rule.y+size*0.25;fragment.span.size=size;
        items[anchor]=Some(fragment);count+=1;
    }
    count
}
fn roots(items:&mut [Option<Fragment>],rules:&[Rule],body:f64)->usize {
    let order=index_y(items);
    let root_ids:Vec<_>=items.iter().enumerate().filter_map(|(i,f)|f.as_ref().filter(|f|f.text=="√").map(|_|i)).collect();
    let mut count=0;
    for i in root_ids {
        let Some(root)=items[i].clone() else {continue};
        let rule=rules.iter().take(4096).filter(|r|r.width>body*0.25&&r.thickness<body*0.15&&(r.x-(root.x+root.width)).abs()<body*0.8&&(r.y-root.y).abs()<body*1.8).min_by(|a,b|(a.x-root.x-root.width).abs().total_cmp(&(b.x-root.x-root.width).abs()));
        let Some(rule)=rule else {continue};
        let mut radicand=Vec::new(); let mut degree=Vec::new();
        for j in nearby_y(&order,root.y,body*2.0) {
            if i==j {continue;}
            let Some(a)=&items[j] else {continue};
            if a.math.is_none()&&!eligible(&a.text) {continue;}
            let center=a.x+a.width*0.5;
            if center>=rule.x-body*0.1&&center<rule.x+rule.width+body*0.1&&a.y>rule.y+body*0.2&&a.y<rule.y+body*2.0 {radicand.push(j);}
            else if a.size<root.size*0.8&&a.x>=root.x-body*0.4&&a.x+a.width<=rule.x&&a.y<root.y-body*0.1 {degree.push(j);}
        }
        if radicand.is_empty()||radicand.len()>64 {continue;}
        let mut f=root;
        let baseline=radicand.iter().filter_map(|j|items[*j].as_ref()).map(|a|a.y).fold(f64::NEG_INFINITY,f64::max);
        let arg=merge_group(radicand.into_iter().filter_map(|j|items[j].take()).collect());
        let degree=merge_group(degree.into_iter().filter_map(|j|items[j].take()).collect());
        f.math=Some(if degree.is_empty(){format!("\\sqrt{{{arg}}}")}else{format!("\\sqrt[{degree}]{{{arg}}}")});
        f.span.text="root".into(); f.span.width=rule.x+rule.width-f.x;f.span.y=baseline;
        items[i]=Some(f);count+=1;
    }
    count
}
fn attach_scripts(fragments:&mut Vec<Fragment>)->usize {
    let mut items:Vec<Option<Fragment>>=std::mem::take(fragments).into_iter().map(Some).collect();
    let mut bases:Vec<_>=items.iter().enumerate().filter_map(|(i,a)|a.as_ref().map(|a|(a.size,i))).collect();
    bases.sort_by(|a,b|b.0.total_cmp(&a.0));
    let mut xorder:Vec<_>=items.iter().enumerate().filter_map(|(i,a)|a.as_ref().map(|a|(a.x,i))).collect();
    xorder.sort_by(|a,b|a.0.total_cmp(&b.0));
    let mut count=0;
    for (_,i) in bases {
        let Some(base)=items[i].clone() else {continue};
        if base.math.is_none()&&(!eligible(&base.text)||base.text.chars().all(|c|!c.is_alphanumeric())) {continue;}
        let operator=matches!(base.text.as_str(),"∑"|"∏"|"∐"|"∫"|"∮"|"lim"|"max"|"min");
        let left=if operator{base.x-base.size*0.6}else{base.x+base.width-base.size*0.2};
        let right=base.x+base.width+base.size*4.0;
        let lo=xorder.partition_point(|(x,_)|*x<left);
        let mut supers=Vec::new();let mut subs=Vec::new();
        for (_,j) in xorder[lo..].iter().take_while(|(x,_)|*x<right).take(128) {
            if *j==i {continue;}
            let Some(a)=&items[*j] else {continue};
            if a.size>base.size*0.88 || a.size<base.size*0.38 || (a.math.is_none()&&!eligible(&a.text)) {continue;}
            let delta=a.y-base.y;
            if delta < -base.size*0.16&&delta > -base.size*(if operator{1.8}else{1.05}) {supers.push(*j);}
            else if delta>base.size*0.09&&delta<base.size*(if operator{1.8}else{0.8}) {subs.push(*j);}
        }
        let take_script=|ids:&mut Vec<usize>| {
            if ids.is_empty(){return;}
            let first=items[ids[0]].as_ref().unwrap();
            let max_gap=if operator{base.size*0.9}else{base.size*0.5};
            if first.x>base.x+base.width+max_gap {ids.clear();return;}
            let y=first.y;let mut edge=first.x;
            ids.retain(|j|{let a=items[*j].as_ref().unwrap();let take=(a.y-y).abs()<a.size*0.27&&a.x-edge<base.size*0.55;if take {edge=a.x+a.width;}take});
        };
        take_script(&mut supers);take_script(&mut subs);
        if supers.is_empty()&&subs.is_empty(){continue;}
        let mut rightmost=base.x+base.width;
        let mut tex=source_math(&base);
        for (ids,kind) in [(subs,'_'),(supers,'^')] {
            if ids.is_empty(){continue;}
            let group:Vec<_>=ids.into_iter().filter_map(|j|items[j].take()).collect();
            for a in &group {rightmost=rightmost.max(a.x+a.width);}
            tex.push(kind);tex.push('{');tex.push_str(&group.iter().map(source_math).collect::<Vec<_>>().join(""));tex.push('}');
        }
        let mut f=base;f.math=Some(tex);f.span.width=rightmost-f.x;
        items[i]=Some(f);count+=1;
    }
    fragments.extend(items.into_iter().flatten());count
}

pub(crate) fn reconstruct(spans:Vec<Span>,rules:&[Rule],body:f64)->(Vec<Fragment>,usize) {
    let mut items:Vec<_>=fragments(spans).into_iter().map(Some).collect();
    let mut count=fractions(&mut items,rules,body);
    count+=roots(&mut items,rules,body);
    let mut fragments:Vec<_>=items.into_iter().flatten().collect();
    count+=attach_scripts(&mut fragments);
    (fragments,count)
}

pub(crate) fn render_line(spans:&[Fragment])->(String,bool) {
    let mut math:Vec<_>=spans.iter().map(|f|f.math.is_some()).collect();
    // Propagate through numeric operands, single-letter identifiers and
    // delimiters, stopping at prose words and genuine layout gaps.
    for i in 1..spans.len() {
        if math[i-1]&&eligible(&spans[i].text)&&spans[i].x-spans[i-1].x-spans[i-1].width<spans[i].size*0.9 {math[i]=true;}
    }
    for i in (0..spans.len().saturating_sub(1)).rev() {
        if math[i+1]&&eligible(&spans[i].text)&&spans[i+1].x-spans[i].x-spans[i].width<spans[i].size*0.9 {math[i]=true;}
    }
    let display=!spans.is_empty()&&math.iter().all(|m|*m);
    let mut out=String::new();let mut active=false;let mut end=None;
    for (i,span) in spans.iter().enumerate() {
        if active&&!math[i] {out.push_str("\\)");active=false;}
        if end.is_some_and(|x|span.x-x>span.size*0.18)&&!active {out.push(' ');}
        if math[i] {
            if !active {out.push_str(if display{"\\["}else{"\\("});active=true;}
            out.push_str(&source_math(span));
        } else {
            let mut text=escape_tex(&span.text);
            if span.bold {text=format!("\\textbf{{{text}}}");}
            if span.italic {text=format!("\\textit{{{text}}}");}
            out.push_str(&text);
        }
        end=Some(span.x+span.width);
    }
    if active {out.push_str(if display{"\\]"}else{"\\)"});}
    (out.trim().to_string(),display)
}
