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
            let choosing = false;

            menu.makeCommandList = function () {
                if (choosing) {
                    this.addCommand('简体中文', 'chooseLanguage', true, 'sc');
                    this.addCommand('English', 'chooseLanguage', true, 'en');
                } else {
                    this.addCommand('语言 / Language', 'language');
                    makeSystemCommands();
                }
            };

            menu.getCommandHelpText = function (symbol = this.currentSymbol()) {
                if (symbol === 'language') return chinese ? '选择游戏语言。' : 'Choose the game language.';
                if (symbol !== 'chooseLanguage') return systemHelp(symbol);
                if (this.currentExt() === current) return chinese ? '当前使用的语言。' : 'Current game language.';
                return chinese ? '确认后将以所选语言重新载入标题画面。' : 'Confirm to reload the title screen in this language.';
            };

            function showSystem() {
                choosing = false;
                menu.refresh();
                menu.selectSymbol('language');
                menu.activate();
            }

            menu.setHandler('language', () => {
                choosing = true;
                menu.refresh();
                menu.selectExt(current);
                menu.activate();
            });
            menu.setHandler('cancel', () => {
                if (choosing) showSystem();
                else this.onOptionWindowCancel();
            });
            menu.setHandler('chooseLanguage', () => {
                const code = menu.currentExt();
                if (code === current) {
                    showSystem();
                } else if (!OmoriLocale.switchTo(code)) {
                    SoundManager.playBuzzer();
                    menu.activate();
                    menu._helpWindow.setText(chinese ? '未能保存语言设置，请重试。' : 'Could not save the language setting. Try again.');
                }
            });
            menu.refresh();
        };
    }

    window.OmoriLanguageMenu = {install};
})();
