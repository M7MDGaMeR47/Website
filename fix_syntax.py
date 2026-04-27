import re

with open('dashboard.html', 'r', encoding='utf-8') as f:
    text = f.read()

# Fix broken template string formatting
text = text.replace('`page - ${ pageName } `', '`page-${pageName}`')
text = text.replace('`nav - ${ pageName } `', '`nav-${pageName}`')
text = text.replace('`< i data - lucide="${iconName}" class="w-5 h-5 text-[#F5C97A]"></i > `', 
                    '`< i data-lucide="${iconName}" class="w-5 h-5 text-[#F5C97A]"></i>`')
text = text.replace('`Action: ${ textContent }`', '`Action: ${textContent}`')

# Fix missing backticks from my multi_replace
text = text.replace('card.innerHTML = \\`\n', 'card.innerHTML = `\n')
text = text.replace('                    \\`;\n', '                    `;\n')

with open('dashboard.html', 'w', encoding='utf-8') as f:
    f.write(text)

with open('mentors.html', 'r', encoding='utf-8') as f:
    text2 = f.read()

text2 = text2.replace('card.innerHTML = \\`\n', 'card.innerHTML = `\n')
text2 = text2.replace('                    \\`;\n', '                    `;\n')

with open('mentors.html', 'w', encoding='utf-8') as f:
    f.write(text2)

print("Formatting fixes applied")
