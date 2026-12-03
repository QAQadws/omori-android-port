/* Extend only the title scene's system options. The in-game menu shares its window class. */
(function () {
    'use strict';

    function install() {
        const title = Scene_OmoriTitleScreen.prototype;
        const createSystemOptions = title.createSystemOptionsWindow;
        title.createSystemOptionsWindow = function () {
            createSystemOptions.call(this);
            const menu = this._systemOptionsWindow;
            const makeSystemCommands = menu.makeCommandList.bind(menu);
            const systemHelp = menu.getCommandHelpText.bind(menu);
            const current = OmoriLocale.current();
            const chinese = current === 'sc';
            let submenu = null;

            function letters() {
                const names = window.OmoriHost && OmoriHost.list('save');
                return names ? JSON.parse(names).filter(name => /^___for_[^/\\]*___\.txt$/.test(name)) : [];
            }

            menu.makeCommandList = function () {
                if (submenu === 'language') {
                    this.addCommand('简体中文', 'chooseLanguage', true, 'sc');
                    this.addCommand('English', 'chooseLanguage', true, 'en');
                } else if (submenu === 'letters') {
                    for (const name of letters()) this.addCommand(name.slice(7, -7) || name, 'exportLetter', true, name);
                } else {
                    this.addCommand('语言 / Language', 'language');
                    if (letters().length) this.addCommand(chinese ? '结局信件' : 'Ending Letters', 'letters');
                    makeSystemCommands();
                }
            };

            menu.getCommandHelpText = function (symbol = this.currentSymbol()) {
                if (symbol === 'language') return chinese ? '选择游戏语言。' : 'Choose the game language.';
                if (symbol === 'letters') return chinese ? '导出结局后保存的信件。' : 'Export a letter saved after an ending.';
                if (symbol === 'exportLetter') return chinese ? '按确认选择信件的保存位置。' : 'Confirm to choose where to save this letter.';
                if (symbol !== 'chooseLanguage') return systemHelp(symbol);
                if (this.currentExt() === current) return chinese ? '当前使用的语言。' : 'Current game language.';
                return chinese ? '确认后将以所选语言重新载入标题画面。' : 'Confirm to reload the title screen in this language.';
            };

            function showSystem(symbol) {
                submenu = null;
                menu.refresh();
                menu.selectSymbol(symbol);
                menu.activate();
            }

            menu.setHandler('language', () => {
                submenu = 'language';
                menu.refresh();
                menu.selectExt(current);
                menu.activate();
            });
            menu.setHandler('letters', () => {
                submenu = 'letters';
                menu.refresh();
                menu.select(0);
                menu.activate();
            });
            menu.setHandler('cancel', () => {
                if (submenu) showSystem(submenu);
                else this.onOptionWindowCancel();
            });
            menu.setHandler('chooseLanguage', () => {
                const code = menu.currentExt();
                if (code === current) {
                    showSystem('language');
                } else if (!OmoriLocale.switchTo(code)) {
                    SoundManager.playBuzzer();
                    menu.activate();
                    menu._helpWindow.setText(chinese ? '未能保存语言设置，请重试。' : 'Could not save the language setting. Try again.');
                }
            });
            menu.setHandler('exportLetter', () => {
                const name = menu.currentExt();
                menu.activate();
                if (!OmoriHost.exportEndingLetter(name)) {
                    SoundManager.playBuzzer();
                    menu._helpWindow.setText(chinese ? '未能导出信件。' : 'Could not export the letter.');
                }
            });
            menu.refresh();
        };
    }

    window.OmoriLanguageMenu = {install};
})();
