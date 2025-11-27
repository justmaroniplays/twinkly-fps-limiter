import QtQuick.Layouts

Item {
    anchors.fill: parent

    Column{
        width: parent.width
        height: parent.height
        spacing: 10

		Rectangle{
			id: scanningItem
			height: 50
			width: 350
			visible: service.controllers.length === 0
			color: theme.background2
			radius: theme.radius

			BusyIndicator {
				id: scanningIndicator
				height: 30
				anchors.verticalCenter: parent.verticalCenter
				width: parent.height
				Material.accent: "#88FFFFFF"
				running: scanningItem.visible
			}  

			Column{
				width: childrenRect.width
				anchors.left: scanningIndicator.right
				anchors.verticalCenter: parent.verticalCenter

				Text{
					color: "White"
					text: "Searching network for Twinkly Devices..." 
					font.pixelSize: 14
					font.family: theme.secondaryfont
				}
				Text{
					color: "White"
					text: "This may take several minutes..." 
					font.pixelSize: 14
					font.family: theme.secondaryfont
				}

			}
		}    
    
        Pane {
            width: 352
            height: 136
            padding: 8

            background: Rectangle {
                color: theme.background2
                radius: 8
            }

            ColumnLayout {
                spacing: 4
                anchors.fill: parent

                Text{
                    color: "White"
                    text: "Manually Specify IP Address" 
                    font.family: theme.primaryfont
                    font.weight: Font.Bold
                    font.pixelSize: 16
                }

                TextField {

                    Layout.preferredWidth: 334
                    id: discoverIP
                    color: theme.secondarytextcolor
                    font.family: theme.secondaryfont

                    validator: RegularExpressionValidator {
                        regularExpression:  /^((?:[0-1]?[0-9]?[0-9]|2[0-4][0-9]|25[0-5])\.){0,3}(?:[0-1]?[0-9]?[0-9]|2[0-4][0-9]|25[0-5])$/
                    }
                    
                    onEditingFinished: {
                        discovery.forceDiscovery(discoverIP.text);
                    }

                    background: Rectangle {
                        color: theme.background3
                        radius: 4
                    }
                }

                SButton{
                    Layout.alignment: Qt.AlignRight
                    color: hovered ? Qt.darker("#531B1B", 1.5) : "#531B1B"
                    label.font.pixelSize: 16
                    label.text: "Clear IP Cache"

                    onClicked : {
                        cacheBurnBox.visible = true
                    }
                }

            }
        }

        Repeater{
            model: service.controllers

            delegate: Pane {
                id: root
                width: 352 // set Width
                height: (contentHeight + padding * 2) + 30// dynamic height based on content
                padding: 12

                background: Rectangle {
                    //color: theme.background2
                    color: "#070d16"
                    radius: 8
                    border.color: "#18232e"
                    border.width: 3
                }

                property var device: model.modelData.obj

                ColumnLayout{
                    width: parent.width
                    spacing: 4

                    Item{
                        height: 80

                        Image {
                            x: 10
                            y: 0
                            width: 120
                            height: 120
                            source: root.device.deviceImage
                            antialiasing: false
                            mipmap: false
                        }

                        Text{
                            x: 140
                            y: 0
                            id: deviceName
                            color: theme.primarytextcolor
                            text: root.device.name
                            font.pixelSize: 18
                            font.family: theme.primaryfont
                            font.weight: Font.Bold
                            verticalAlignment: Text.AlignVCenter
                        }

                        Text{
                            x: 140
                            y: 26
                            font.pixelSize: 12
                            font.family: "Montserrat Regular"
                            verticalAlignment: Text.AlignVCenter
                            color: theme.secondarytextcolor
                            text: `ID: ${root.device.id}`
                        }

                        Text{
                            x: 140
                            y: 42
                            font.pixelSize: 12
                            font.family: "Montserrat Regular"
                            verticalAlignment: Text.AlignVCenter
                            color: theme.secondarytextcolor
                            text: `Model: ${root.device.model}`
                        }

                        Text{
                            x: 140
                            y: 58
                            font.pixelSize: 12
                            font.family: "Montserrat Regular"
                            verticalAlignment: Text.AlignVCenter
                            color: theme.secondarytextcolor
                            text: "IP Address: " + root.device.ip ?? "Unknown"
                        }

                        SIconButton{
                            x: 300
                            y: 0
                            id: removeButton
                            width: 24
                            height: 24
                            iconSize: height
                            
                            icon.source: "qrc:/icons/Resources/Icons/Material/close_white_48dp.svg"

                            onClicked: {
                                discovery.remove(root.device);
                            }
                        }

                        SButton {
                            id: deviceLink
                            x: 140
                            y: 80

                            color: (root.device.paired === true) ? hovered ? Qt.darker("#394e61", 1.5) : "#394e61" : hovered ? Qt.darker("#5664b1", 1.5) : "#5664b1"

                            label.font.pixelSize: 16
                            label.text: (root.device.paired === true) ? "Unlink" : "Link"
                            label.font.family: "Red Hat Display"
                            label.font.bold: true

                            width: 190
                            height: 32
 
                            onClicked: {
                                if(root.device.paired === true){
                                    discovery.unlink(root.device);
                                }else {
                                    discovery.link(root.device);
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    //I'll burn this down once I get a better idea of how to do it.
    //For now it'll serve its purpose.
    Rectangle{
    id: cacheBurnBox
    height: 200
	width: 520
    radius: 8
    color: theme.background2
    visible: false

        Text{
            topPadding: 16
            anchors.horizontalCenter: parent.horizontalCenter

	    	color: "White"
	    	text: "Are you sure you want to clear the cache?" 
	    	font.pixelSize: 24
	    	font.family: theme.primaryfont
            wrapMode: Text.Wrap
	    }

        SButton{
            width: 132
            x: 122
            y: 92

            color: hovered ? Qt.darker(theme.background4, 1.5) : theme.background4
            label.font.pixelSize: 24
            label.text: "Go Back"

            onClicked : {
                cacheBurnBox.visible = false
            }
        }

        SButton{
            width: 132
            x: 278
            y: 92

            color: hovered ? Qt.darker("#531B1B", 1.5) : "#531B1B"
            label.font.pixelSize: 24
            label.text: "I'm Sure"

            onClicked : {
                discovery.purgeIPCache();
                cacheBurnBox.visible = false
            }
        }
    }
}