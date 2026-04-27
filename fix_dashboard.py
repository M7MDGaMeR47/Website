import re

with open('dashboard.html', 'r', encoding='utf-8') as f:
    text = f.read()

aside_match = re.search(r'<aside id="right-sidebar"[\s\S]*?</aside>', text)
if aside_match:
    aside_content = aside_match.group(0)
    
    text = text.replace(aside_content, '')
    
    text = re.sub(r'</body>\s*</html>\s*Sidebar \(Widgets\) - Only on Home -->', '', text)
    text = re.sub(r'</div>\s*<!-- Floating Chat Button -->', '<!-- Floating Chat Button -->', text)
    text = re.sub(r'</button>\s*</div>\s*<!-- Scripts -->', '</button>\n\n<!-- Scripts -->', text)
    
    if '</main>' in text:
        text = text.replace('</main>', '</main>\n\n<!-- Sidebar (Widgets) - Only on Home -->\n' + aside_content, 1)
        
    with open('dashboard.html', 'w', encoding='utf-8') as f:
        f.write(text)
    print("Dashboard layout fixed successfully!")
else:
    print("Could not find right-sidebar aside.")
